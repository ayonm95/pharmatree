# Vercel: skip builds that do not change the app

Set in the Vercel project under **Project Settings > Git > Ignored Build Step > Custom**, with the command:

```bash
bash scripts/vercel-ignore.sh
```

The script compares the last deployed commit with the new one:

- **Exit 0, skip the build:** nothing changed in `frontend/`, `package.json` or `package-lock.json`, for example a commit that only touches docs, `evidence/`, `backend/` or `.github/`.
- **Exit 1, build:** something there changed, or the older commit cannot be found.

Keep the setting in the dashboard. An `ignoreCommand` in a root `vercel.json` clashed with Vercel's Next.js build.
