# BTG on GitHub Codespaces

This folder is prepared to run the existing application in GitHub Codespaces.
The original app source and archive URL data have been retained.

## Create the Codespace

1. Create a **private** GitHub repository.
2. Upload the contents of this project folder to the repository root
   (the `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `artifacts/`
   and `.devcontainer/` should be at the repository root).
3. On GitHub, choose **Code → Codespaces → Create codespace on main**.
4. Wait for the development container to build and for `postCreateCommand`
   to finish installing dependencies.

## Run the application

In the Codespaces terminal:

    pnpm dev:codespaces

Codespaces forwards:
- Frontend: port 5173 (opens in the browser)
- Express API: port 3001

The frontend proxies `/api` requests to the backend. The API health check is:

    http://localhost:3001/api/healthz

## Useful checks

    node --version
    pnpm --version
    unar -v
    ffmpeg -version
    ffprobe -version
    pnpm --filter @workspace/btg-browser build
    pnpm --filter @workspace/api-server typecheck
    pnpm --filter @workspace/btg-browser typecheck

## Notes

- The container uses Node.js 24, pnpm 10, `unar`, FFmpeg and ffprobe.
- The app's archive download and extraction features need outbound network
  access to the Internet Archive.
- Keep the repository private: the project contains attached documents and
  archive URL data.
- This package configures a development environment; it does not deploy a
  permanently hosted public website. GitHub Codespaces has monthly usage
  quotas and may stop the machine when idle.
- No successful build or live runtime test is claimed here; dependency
  installation and application tests must run in the created Codespace.

## Automatic Wayback 429 fallback (GitHub Actions)

BTG first tries the normal direct Wayback download. If Wayback responds with
HTTP 429, BTG can automatically start the workflow in
`.github/workflows/wayback-relay.yml`. A GitHub-hosted runner downloads the RAR
and returns it to the Codespaces API as a short-lived Actions artifact. BTG
then continues its normal extraction and audio processing. No manual download
or upload is involved.

### One-time GitHub token setup

1. In GitHub, open **Settings → Developer settings → Personal access tokens →
   Fine-grained tokens** and create a token.
2. Select your BTG repository only under **Repository access**.
3. Under **Repository permissions**, set **Actions: Read and write**. No other
   repository permission is required for this relay.
4. In the repository, open **Settings → Secrets and variables → Codespaces**.
   Create a Codespaces secret named `BTG_GITHUB_TOKEN`, paste the token as its
   value, and grant access to this repository.
5. Make sure `.github/workflows/wayback-relay.yml` and the updated API source
   are committed and pushed to the repository's default branch. The workflow
   must exist on the default branch before GitHub will accept workflow dispatch.
6. Stop and start the Codespace so the new secret is available to the API.

BTG detects the repository and current branch from the Codespace checkout; no
repository name or token needs to be put in source code. Keep the token only in
Codespaces secrets, never in a committed `.env` file.

The relay accepts only URLs from BTG's existing allowlist and only
`web.archive.org` `.rar` URLs. The temporary Actions artifact is deleted after
BTG retrieves it (with a one-day expiry as a backup). GitHub Actions usage
limits still apply, and a GitHub-hosted runner may also be rate-limited by
Wayback; if that happens, BTG reports the relay's error rather than asking you
to handle the file manually.
