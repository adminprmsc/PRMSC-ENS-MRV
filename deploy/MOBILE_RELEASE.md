# Mobile app release routine

Follow this every time `MobileOperator/` changes and a build is made. A mobile
change is finished only when the new version is published in the Manager
Operations portal.

## Credentials

- The user shares the Manager Operations login (to publish) and the server
  login (only if the backend or portal must be deployed). If one is missing,
  do every step that doesn't need it, then ask.
- Never write credentials to a file, commit, log, or command the user will
  see. Never reuse a login for anything the user didn't share it for.

## Steps

1. **Version.** In `MobileOperator/android/app/build.gradle`, add 1 to
   `versionCode` and raise `versionName` (6.1 → 6.2). It must be higher than
   the published one (`https://mrv.essprmsc.com/api/mobile-app/latest`), use
   numbers and dots only, and match the version published in step 6. The app's
   update notice compares the two.
2. **Check.** In `MobileOperator/`: `npx tsc --noEmit` and `npx jest`. No new
   failures compared with before the change.
3. **Build.** First copy any other APK out of
   `MobileOperator/android/app/build/outputs/apk/release/`, because the build
   deletes it. Then, in `MobileOperator/`: `npm run android:release`. The result
   is `app-release.apk` in that folder. Keep signing with the same
   `debug.keystore`: with another key, phones refuse the update.
4. **Test.** On an emulator or phone, install the published APK, then the new
   one over it (`adb install -r`). Open the app and check that the change works
   and the sign-in screen shows the new version.
5. **Server first.** Commit and push the change to `main`, leaving out unrelated
   files. If the app needs backend or portal changes, deploy them before
   publishing: back up the database, then on the server, in `~/PRMSC-ENS-MRV`:

   ```bash
   git pull --ff-only origin main
   docker compose --env-file .env.docker up -d --build
   ```

   Migrations run when the backend starts. Versions already on phones must keep
   working, so don't break or redirect `http://mrv.essprmsc.com/api`.
6. **Publish.** Portal → Manager Operations → Mobile app
   (`https://mrv.essprmsc.com/hq/mobile-app`): upload the APK with its version
   and short notes in plain words for operators. Without a browser, sign in with
   `POST /api/auth/login`, then send multipart `file`, `version` and `notes` to
   `POST /api/mobile-app/releases`.
7. **Verify.** `/api/mobile-app/latest` shows the new version, and the file from
   `https://mrv.essprmsc.com/api/mobile-app/download` is identical to the one
   built. If it is broken, withdraw it on the same page; the previous version
   becomes current again.
8. **Report.** Tell the user the version, what changed, what was not tested, and
   the link to share with the team: `https://mrv.essprmsc.com/app`.
