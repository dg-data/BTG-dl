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
