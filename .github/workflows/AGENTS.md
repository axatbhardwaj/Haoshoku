# .github/workflows/

GitHub Actions CI/CD workflows.

## Files

| File                 | What                               | When to read                              |
| -------------------- | ---------------------------------- | ----------------------------------------- |
| `publish-to-npm.yml` | Automates NPM package publishing   | Modifying the release process             |
| `ci.yml`             | Runs the Bun suite, renders the glass report in Chrome and compares the bundled Aurora theme and wallpaper with their pinned commit on PRs and `stable` pushes | Changing CI checks |
| `release-binary.yml` | Builds and attaches Linux binaries on published releases | Changing binary releases |
