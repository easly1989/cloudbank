# Releasing the Android app

When a GitHub Release is published, and it is not a pre-release, the job `android` of `release.yml` builds the
app and attaches three files to it: `cloudbank-X.Y.Z.apk`, `cloudbank-X.Y.Z.aab` and `cloudbank-X.Y.Z.sha256`.
The job is off until the steps below are done. The container image does not wait for it, and does not change when
it fails.

## The key

Android updates an app only when the new version is signed with the same key. **If the key is lost, nobody can
update: people must uninstall the app, and that deletes the accounts in it.** Whoever has the key and its
password can make updates that phones accept as CloudBank's.

1. Make the key on your own computer, outside this repository. `keytool` comes with the JDK. It asks for a
   password: use a new, long one from your password manager.

   ```bash
   keytool -genkeypair -keystore cloudbank.p12 -storetype PKCS12 -alias cloudbank \
     -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=CloudBank"
   ```

2. Keep safe copies before you go on: the file `cloudbank.p12` in at least two places that do not depend on
   each other, one of them offline, and the password in your password manager, not next to the file. Open each
   copy once to see that it works:

   ```bash
   keytool -list -keystore COPY_OF_cloudbank.p12
   ```

3. Write the key's fingerprint to `android/signing-cert.sha256`, in Git Bash on Windows, and merge that file. The
   job signs only with the key that it names, so it must be in the release's tag. It is not a secret.

   ```bash
   keytool -exportcert -keystore PATH_TO/cloudbank.p12 -alias cloudbank | sha256sum | cut -c 1-64 > android/signing-cert.sha256
   ```

   Compare it with the SHA-256 that `keytool -list` showed in step 2, without the colons and in lowercase. A
   mistyped password still makes the command write a number, one that belongs to no key. A wrong file shows only at
   the first release, and then takes a new patch release.

4. Make the environment `android-release` on GitHub, which will hold the key. Only a tag `v*` can use it, and only
   after the owner has approved that run. Or do it in Settings › Environments: required reviewer, "Selected branches
   and tags", tag `v*`. There, also turn off "Allow administrators to bypass configured protection rules".

   ```bash
   gh api -X PUT repos/easly1989/cloudbank/environments/android-release --input - <<EOF
   {"reviewers": [{"type": "User", "id": $(gh api users/easly1989 --jq .id)}],
    "deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
   EOF
   gh api -X POST repos/easly1989/cloudbank/environments/android-release/deployment-branch-policies \
     -f name='v*' -f type=tag
   ```

5. Put the key in that environment. **Never make these secrets of the repository**: a workflow on any branch could
   read them there. Without a value, `gh` asks for it.

   | Secret | Command |
   | --- | --- |
   | `ANDROID_KEYSTORE_BASE64`, the file as text | `base64 cloudbank.p12 \| gh secret set ANDROID_KEYSTORE_BASE64 --env android-release` |
   | `ANDROID_KEYSTORE_PASSWORD`, the password | `gh secret set ANDROID_KEYSTORE_PASSWORD --env android-release` |
   | `ANDROID_KEY_ALIAS`, which is `cloudbank` | `gh secret set ANDROID_KEY_ALIAS --env android-release` |
   | `ANDROID_KEY_PASSWORD`, the same password again: a PKCS12 file has only one | `gh secret set ANDROID_KEY_PASSWORD --env android-release` |

   GitHub never shows a secret again, so it is not one of the safe copies.

6. Turn the job on, when the file of step 3 is merged: `gh variable set ANDROID_RELEASE_ENABLED --body true`. Any
   other value turns it off.

## What the job does

`android-release.yml` has the steps, and `release.sh` does the work. "Build" makes the app without the key and
hands it over as an artifact, not signed, which GitHub deletes after a day. "Sign" waits for the owner's approval.
It stops with a message, and attaches nothing, when a secret is missing, the key does not open or is not the one of
`signing-cert.sha256`, or what it made is not signed with it or not in that version. So it never signs with another
key. A tag that is not `vX.Y.Z` stops "Build". After a wrong secret, correct it and start
"Sign" again, or "Build" when the artifact is gone.

The app and the server in it have the version of the release. Android compares only the version code:
`X * 1000000 + Y * 10000 + Z * 100 + N`, so 3.24.0 is 3240000. `N` counts the rebuilds.

- **To build a release once more**, start "android / Build" of its run again. "Sign" follows by itself, `N` goes up
  by one and the files of the release are replaced. Do not choose "Re-run all jobs": that pushes the container image
  again, as `:main` too, even when a newer one is out.
- **Never publish a tag again** after deleting its release. `N` would start from 0, and phones refuse a number that is
  not higher. Make a new patch instead.

## The dry run

`android.yml` runs the same steps on every pull request that touches the app, the server or the pages, and with
`gh workflow run android.yml --ref BRANCH`. It signs with a key that it makes and deletes, publishes nothing and
gets no secrets. On your own computer, in Git Bash on Windows:

```bash
bash android/release.sh build v3.24.0
DRY_RUN=true bash android/release.sh sign v3.24.0
```
