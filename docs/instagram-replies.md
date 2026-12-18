# Instagram replies in the DM queue

The Instagram tab (`/gtm/brands/instagram`) works without any of this: messages
are drafted, copied into Instagram by hand and marked sent with a button. This
connects the Instagram account the DMs are sent from to Meta, so that:

- a brand's reply lands on the lead by itself (Sent tab: the reply text, and
  the lead is marked *replied*);
- a DM sent from the Instagram app marks the lead *sent* without anyone
  pressing "Mark sent", and a later message to the same brand counts as its
  follow-up;
- a brand that replied can be answered from the page ("Send on Instagram"),
  inside the 24 hours Instagram allows after their last message.

Instagram's API never allows the **first** message to a brand that has not
written to us. That part stays by hand, whatever is configured here.

## What it needs

1. The sending account must be an Instagram **professional** account
   (Business or Creator).
2. A Meta app (developers.facebook.com → My Apps → Create app → type
   *Business*) with the **Instagram** product, set up for
   *Instagram API with Instagram Login*.
3. The sending account added to the app (App roles → Instagram testers, then
   accept the invite in the Instagram app: Settings → Website permissions →
   Apps and websites → Tester invites). With the account in a role on the
   app, *standard access* is enough and no app review is needed.
4. Permissions: `instagram_business_basic`,
   `instagram_business_manage_messages`.
5. In the app's Instagram settings, generate an access token for the account
   and put it in `IG_ACCESS_TOKEN`. It lives 60 days; the weekday
   `/api/cron/instagram-drafts` exchanges it for a fresh one every week and
   keeps that in `prospector_settings` (key `instagram_token`), so it never
   has to be pasted again. The morning brief says so if renewals fail for
   three days or fewer than ten days remain; pasting a new token into Vercel
   then takes over at once.
6. Webhooks → Instagram → callback URL
   `https://<ops domain>/api/instagram/webhook`, verify token = the value of
   `META_VERIFY_TOKEN` below, and subscribe to the **messages** field.

## Environment variables (Vercel, ops project)

| Variable | What |
|---|---|
| `META_APP_SECRET` | App settings → Basic → App secret. |
| `IG_APP_SECRET` | The *Instagram app secret* on the Instagram API setup page. Every webhook POST must be signed with one of these two secrets (Meta does not say plainly which it uses); with neither set, every POST is refused and the refusal is logged as `[instagram-webhook] signature refused`. |
| `META_VERIFY_TOKEN` | Any long random string; the same one typed into the webhook setup. |
| `IG_ACCESS_TOKEN` | The account's access token from step 5. Used to look up who wrote and to send answers. |
| `IG_GRAPH_VERSION` | Optional, default `v21.0`. |

With `IG_ACCESS_TOKEN` unset the page hides "Send on Instagram"; with the
webhook not subscribed nothing arrives. Both fail quietly and the queue keeps
working by hand.

## Where things go

- Every message, both directions: `prospector_dm_messages` (ops Supabase),
  keyed on Meta's message id so a redelivery is a no-op.
- The lead: `ig_user_id` (the brand's Instagram-scoped id, set the first time
  it is seen), `dm_state` / `dm_replied_at` / `dm_reply_text`,
  `dm_sent_at` + `dm_sent_by = 'instagram'` for sends seen through echoes.
- Code: `server/routes/instagram-webhook.js`, `server/lib/instagram-graph.js`.

## The whole flow, for the person who sends the DMs

This is the founder's board, "Direct brand acquisition via DMs", as the page
runs it. Every message to a brand is sent by a person in Instagram. The page
finds the brand, writes the message, counts, and says what is due next. The
only message the page can send itself is an answer inside the 24 hours after
a brand wrote to us ("Send on Instagram", above).

### Targets

50 first DMs a day, 250 a week (Monday to Sunday) and 1,000 a month, counted
in UTC. The line at the top reads "Today 12 of 50 · This week 80 of 250 · This
month 310 of 1,000". "Change targets" sets the three numbers for the whole
team.

When a number is reached, the To send tab says the day's (or week's, or
month's) DMs are done and when the next ones open, and "Copy and open DM" is
switched off for new first DMs. Follow-ups, answers and after sign-up messages
are never held back. A DM that has already gone can always be marked sent,
whatever the count: the record has to stay true.

Each weekday morning the page writes only the messages the rest of the day's
target needs, not the whole queue.

### The first DM and the offer

With "Offer 30 days of complimentary access in the first DM" off, the first DM
is the earlier template and makes no offer. With it on, the first DM and the
follow-up say in one sentence that the brand would get 30 days of
complimentary access to Linkable and help setting up its first campaign. They
never say "free trial", never give a price and never carry a link. Messages
written under the other setting, for brands not yet sent, are written again
over the next rounds; the panel says so when you open one.

### The follow-up: day 5 to day 7

A brand that has not answered shows on the Follow up tab from day 5 after the
first DM. From day 7 it is marked "Last day" and is at the top of the list.
There is one follow-up per brand, ever.

### The private link

Needs the "Private invitation links" switch, and the main app's own switch
"Private brand invitation links".

1. When a brand answers (or you know it answered elsewhere), open it on the
   Sent tab and press "Make private link".
2. The ready message appears with the link in it. Change it if you like, press
   "Copy message and open DM", send it in Instagram, then press "Link sent".
3. The page then says how far the link got: "Link made 3 Jan · opened twice ·
   not used yet · valid until 2 Feb", and "Signed up 5 Jan" once it is used.

The link gives 30 days of complimentary access on the Starter plan's limits,
with no card. It works once and lasts 30 days. "Make a new link" replaces it
(the old one stops working), "Cancel link" ends it. A link with five days or
fewer left that nobody used is listed at the top of the page as a thing to do;
nothing is sent for it.

If the app answers that private links are not available yet, the app update
that makes them has not gone live. Nothing else on the page is affected.

"They said no" on a brand stops everything for it: no link, no further
message.

### After they sign up

Needs the "After sign-up steps" switch. The Signed up tab lists every brand
that registered after a DM, newest first, with its day number, when its access
ends, what it has done in the app (store, campaigns, creators, sample orders,
sales, plan) and the one message that is due:

- **Help them launch**: from day 2 while no campaign is live, and once more
  from day 7. Two nudges at most. When the first campaign goes live there is
  one "Their first campaign is live" message instead, with one tip.
- **Day 15 check-in** (day 15 to day 20): where they stand, and an optional
  20-minute call with the booking link.
- **Day 25 follow-up** (day 25 until the access ends): what they did, and
  choosing a plan in Settings, Plan before the access ends.

For each one: "Write it" (or it is already written), change it if you like,
"Copy and open DM", send it, "Mark sent, next". "Skip this step" drops it for
good. The numbers in a message are the ones the app gave; a draft with any
other number, a price, or a link other than the one that step may carry is
thrown away before you see it.

After that the page only reads the outcome: "Paying since ..." or "Access
ended ..., on Free". A paying brand, a brand whose access ended, and a brand
that said no get no further step.

### The one-call rule

A brand is offered a call once, in the day 15 check-in, and never again by any
other message. After the check-in is marked sent, press "Call booked" or "No
call" on the brand: nothing reads the calendar, so this is by hand (the page
says "marked by the team"). A booked call cannot be booked again.

### Where it lives

- Settings: `prospector_settings` (`dm_daily_target`, `dm_weekly_target`,
  `dm_monthly_target`, `dm_offer_complimentary`, `dm_private_invites`,
  `dm_after_signup`, `dm_after_ai_usd_per_day`).
- The link, the call and the last progress read: columns on
  `prospector_leads` (`dm_invite_*`, `dm_call_*`, `dm_progress`). The steps:
  `prospector_dm_steps`. Migration `052_instagram_dm_pillar4.sql`.
- The hourly run on working days: `/api/cron/instagram-dm-after` (`?dry=1`
  lists what it would do and writes nothing). With both switches off it does
  nothing.
- Code: `server/lib/instagram-dm-after.js`, `server/lib/brandInvites.js`,
  `server/lib/instagram-dm-queue.js`, `server/routes/instagram-dm-after.js`.
