# Purge guide and deployment

The purge uses its own Cloudflare Worker, `cvnka-emote-purge`. It removes emotes
only from cvnka's set, `01GJMVE0HG000B7KWN3FNPZGFB`.

The existing Noita Worker, database, scheduled batches and callback are outside
this deployment. Runfast supplies the guide's URL and normal article styling.

## Prepare and review

Keep the guide source, generated imports and access settings in the ignored
`.private-guide` directory. Set `PRIVATE_GUIDE_PASSWORD` locally, or store a
`password` field in `.private-guide/access.json`. The publisher, preview and
live checks read that setting. Do not commit the password or generated imports.

From the overlay repository root:

```text
npm run prepare:purge
```

This builds the overlays, checks the package and creates the private imports.
It generates the event key once and keeps it in
`streamerbot/private/event-key.json`. Rebuilds retain that key.

The setup import in the password-protected guide includes the event key.
Keep this import private. It grants access only to this purge service.
The 7TV account bearer is never included. Public exports in `streamerbot/dist`
are templates with an empty key.

In `task/runfast`, run `npm run preview:private-guide`. Open
http://127.0.0.1:4184/cvnka-purge/ using the private access details. The page has both imports,
the OBS URLs and the setup steps. It has no text-download links.

For a rehearsal on WUOTE's PC, use
`streamerbot/private/CVNKA-Purge-Test.sb.txt`. Its derived key permits only Test
overlay events. It cannot remove emotes or send Production events.

## First deployment

In Cloudflare **Secrets Store**, create a secret in **default_secrets_store**:

- Name: `TYPING_BOT_7TV_TOKEN`
- Value: typing_bot's fresh 7TV authorization value, including `Bearer `
- Permission scope: **Workers**

The new Worker binds this secret as `SEVENTV_JWT`. It reads the value inside
Cloudflare when it calls 7TV. The deployment checks only the secret's name and
scope. It does not read, download or upload the token. No local token file is used.
The Worker also accepts a bare token and sends exactly one `Bearer ` prefix.

The binding is in `wrangler.purge.json`. This follows Cloudflare's
[Secrets Store integration](https://developers.cloudflare.com/secrets-store/integrations/workers/).

No Twitch app registration, client secret or callback is needed. cvnka connects
her broadcaster account through Streamer.bot's normal Twitch settings. Configure
only asks her for the Streamlabs Socket API Token.

After inspecting the prepared release, run from the overlay repository root:

```text
npm run publish:purge
```

The publisher verifies the release, then creates the purge storage, publishes
the guide, deploys the separate purge Worker and publishes the OBS sources.
It creates the password-cookie signing secret and supplies the prepared event
key automatically. Later releases preserve that event key.

The guide URL is https://runfast.stream/cvnka-purge/. OBS sources are:

- https://cvnkas-chat-overlay.acidflow.stream/purge/test.html
- https://cvnkas-chat-overlay.acidflow.stream/purge/production.html
- https://cvnkas-chat-overlay.acidflow.stream/purge/rules.html

The private guide stays in KV, outside public Pages assets, search and sitemap
files. The publication script never deploys the Noita Worker configuration.

## What is stored

The small `cvnka-purge-db` database has two tables: request receipts and closed
access markers. Receipts prevent duplicate removal requests and resolve uncertain
results before refunding a bullet. There are no Twitch login sessions or cached
emote collections. Balances and the original snapshot stay in Streamer.bot.

Streamer.bot publishes events over HTTPS. OBS receives them through a read-only
Cloudflare WebSocket relay. The OBS pages have no credentials. Cleanup closes
event access and preserves the purge results and records.

## Updates and checks

For an overlay-only fix, edit `src/purge`, run `npm run build` and
`node scripts/check-obs.mjs`, then deploy with
`wrangler deploy --config wrangler.jsonc`. cvnka then opens the OBS source
properties and clicks **Refresh cache of current page**.

For guide, API or import changes, repeat prepare, review and publish. Keep
`streamerbot/private/event-key.json` with the project. A C# change requires a new
setup import and a Streamer.bot restart. Overlay-only fixes do not.

After publication, run `node scripts/check-purge-live.mjs`. Then follow the
guide's **Test overlays** and **Check setup** steps. The automated checks do not
remove real emotes or send donations.
