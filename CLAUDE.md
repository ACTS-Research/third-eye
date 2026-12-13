Read `README.md` and `HANDOFF.md` first.

## How to work with me

1. Before writing code, tell me in a few lines how you will do it and what
   changes for me, and wait for my go. A small change I ask for outright
   can simply be done.
2. Anything that changes how a screen looks or works: show me mock-ups
   first, two or three options on a design canvas, and let me choose. For
   anything that moves, make the mock-up play.
3. "Consider and advise", "review" or "advise" means give me a
   recommendation and wait. Do not build.
4. Run the test suites that cover a change, one at a time. Run all of them
   before a push that touches `engine.js`, `remote.js`, `host.js` or the
   phone's `link.js`. Do not push until they pass, or until a failure is
   shown to happen on the commit before as well.
5. After each push to `main`, check that the "Build and deploy to GitHub
   Pages" run succeeded before telling me it is live.
6. Tell me plainly what you could not verify on real hardware. You cannot
   reach the deployed site, the pairing server or my devices.
7. Work on the session's side branch, where unfinished work can be
   committed and pushed without deploying, and squash it onto `main` when
   it is tested. `main` is what deploys.

## End of a session (local or cloud, any account)

When I say "wrap up", or before a session ends:

1. Update `HANDOFF.md`. At the top, add today's date, then:
   - where things stand, in one or two sentences;
   - the single next step;
   - decisions only I can make, short and written as instructions to me. Remove any that are settled.
2. Say which branch the work is on and whether it's merged into main.
3. Screenshots for my Studio Board. They all live in `screenshots/` at the top of the repo:
   - **Mine (the cover):** exactly one file with "current" in its name, `screenshots/third-eye-current.png`. When I give you a screenshot and say to make it the current one, save that exact image under that name. Don't retake, crop or edit it. If you can't get at the image file itself, tell me; don't recreate it.
   - **Only one "current":** before saving a new one, rename the old one to the date it was made current (or its last commit date), e.g. `third-eye-2026-10-26.png`. Never delete it. If I say "drop the current screenshot", rename it the same way.
   - **Yours:** at the end of a session, if the project has a page you can run here, open its main view in a headless browser at 1440×900 and save the full view (not a detail) as `screenshots/third-eye-session.png`. Skip it if it can't run here (a Mac app, say); never commit a blank or error page. Replace the last one; don't keep a series.
   - Never put "current" in any other file name. Keep each image under about 2 MB (save as .jpg if it's bigger).
   - One time: if a `.board/` folder exists, move its images into `screenshots/` under these names, then delete `.board/`.
4. Commit the handoff (and any screenshots) with the work and push the branch.
