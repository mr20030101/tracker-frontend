# Grey Owls Tracker extension

Logs and times your Remotasks tasks in the tracker from a browser button, for Chrome, Edge and
Brave. It signs in with your tracker account and shows your email and Remotasks ID from your
profile.

- **Floating button:** on Remotasks pages an owl button floats in the corner, showing the task's
  timer while one runs (green dot running, grey paused). Click it to open the extension right there
  on the page, the same as the toolbar button; it follows Remotasks to the next task's ID. Drag it
  anywhere out of the way and it stays there. The **›** at its right end makes it smaller: just the
  timer while a task runs, a small owl otherwise (**‹** brings the full size back). Escape or a click on the page closes it. Turn it off
  (or back on) with **Floating button on Remotasks pages** at the bottom of the extension.
- **Start:** open the extension on the task's Remotasks page (the ID is read from `?sceneId=` and
  filled in for you, on the Requests tab too), or paste a task ID or link, and press Start. The task is
  logged as **In Progress** under the project and stage picked, with its timer running. Your
  project is picked for you (your first assigned one); choose another if you're on more than one. A task
  you logged before picks its timer back up instead. Starting a task pauses any other timer you
  have running.
- **Screenshot link:** paste the link to your screenshot (Snipboard, Lightshot, etc.) on the
  task card and press Save, or just press Submitted, which saves it too. It's the same Screenshot
  link as on the tracker's form; clear the field and Save to remove it.
- **Submitted** marks it Submitted, which stops the timer. **Pause** and **Resume** stop and
  restart the timer without changing the task.
- **Expiry countdown:** the task card shows how long is left before the task expires on Remotasks
  (1 hour 30 minutes after it was started for Attempt, L1 and L10, 2 hours for L0). There are no
  alarms or notifications.
- **Reload** (top right) brings everything up to date from the tracker: your profile, your
  projects, and the task showing. A task that's finished (submitted, expired, or no longer in the
  tracker) is cleared, ready for the next; one still in progress stays.
- **Reset** is for a wrong task ID. It asks whether to **Remove from tracker** (only while the
  task is in progress; any requests on it go too) or **Just clear here**, which keeps it in the
  tracker with its timer paused. Either way the popup is cleared for the right task. If the
  tracker doesn't remove it, Reset says so and leaves it showing.
- **Request an extension or reclaim** sends your lead a request for a task (the current one unless
  you paste another), with a reason, as on the tracker's Submissions table. It only works during
  your lead's shift, and only for your own task while it's In Progress or Expired. The requests
  already sent for that task are listed below the form. Bad video reports are still sent from the
  tracker.
  **Octet Mind** tasks are filed by you, not your lead, on the TASK ISSUES form: Send records the
  request and opens the form in a new tab with your details filled in, at any time of day. Pick
  the reason category there and submit it. Octet Mind tasks also get **Unclaim**, which fills the
  form's issue as **Other: Unclaim**.
  An **RST team's** extensions and reclaims are filed by you too, on the RST Task Extension Form:
  Send records the request and opens the form with your email, the task ID, the reason and the
  project filled in, at any time of day. Check it there and submit it.

Nothing is sent to Remotasks, and nothing on its pages is read or changed: the floating button
only reads the page's address, for the task ID. The extension only talks to the tracker.

## Install

1. Unzip `grey-owls-tracker-extension-v<version>.zip` somewhere it can stay, such as Documents.
   The browser loads it from that folder, so don't delete it afterwards.
2. Open `brave://extensions` (or `chrome://extensions`, `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped **grey-owls-tracker** folder.
5. Click the puzzle-piece icon in the toolbar and pin **Grey Owls Tracker**.
6. Open it, sign in with your tracker account, and pick your project and stage.

To update: when a new version is out, the popup shows **Update available** with the two version
numbers. Press **Update**: it downloads the new zip and opens the extensions page. Unzip it over
the old **grey-owls-tracker** folder, replacing the files, then press **Reload now** in the popup
(or the reload button on the extension's card). The browser doesn't let an unpacked extension
replace its own files, so the unzip step stays manual. Versions before 1.10.0 have no banner:
update those once by hand the same way.

## Packing a new version

Raise `version` in `manifest.json`, then run `npm run pack:extension`. The zip lands in
`extension-build/` (not committed) for sharing with the team, and the site's copy and
`public/downloads/extension-version.json` are updated. Once that's deployed, popups on older
versions show the update banner.

## How it works

`content.js` puts the floating button on Remotasks pages (in a shadow root, so neither side's
styles leak) and opens `popup.html?embedded=1` in an iframe for its panel; the popup then takes
the task ID from the page address it's given instead of the active tab.

`background.js` signs in to Supabase and writes to `task_submissions` and `task_requests` the same
way the tracker's Add Submission form and request buttons do, under the same access rules. The
database keeps the timer (`supabase/migrations/20261024_task_timers.sql`) and checks the lead's
shift on requests.
