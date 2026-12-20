set windows-shell := ["powershell", "-NoProfile", "-Command"]

# List available recipes
default:
    @just --list

build:
    npm run build
    npm run build:frontend

dist:
    npm run dist

# Everything CI runs: linters, both tsconfigs, tests, and generated API docs
check:
    npm run lint
    npm run typecheck
    npx vitest run --config vitest.backend.config.mts --dir ./src
    npx vitest run --config vitest.frontend.config.mts --dir ./frontend/src
    npm run docs:check

# the version .github/workflows/docs.yml builds the published book with
MDBOOK_VERSION := "0.5.4"

# Build the docs book into ./book (`just mdbook serve` previews with live reload)
[unix]
mdbook *ARGS='build':
    @command -v mdbook >/dev/null || { \
      echo "mdbook not installed. cargo install mdbook --version {{ MDBOOK_VERSION }}" >&2; \
      echo "or grab a binary from https://github.com/rust-lang/mdBook/releases" >&2; \
      exit 1; }
    mdbook {{ ARGS }}

# Build the docs book into ./book (`just mdbook serve` previews with live reload)
[windows]
mdbook *ARGS='build':
    @if (-not (Get-Command mdbook -ErrorAction SilentlyContinue)) { Write-Host "mdbook not installed. cargo install mdbook --version {{ MDBOOK_VERSION }}"; Write-Host "or grab a binary from https://github.com/rust-lang/mdBook/releases"; exit 1 }
    mdbook {{ ARGS }}

REMOTE := env_var_or_default("REMOTE", "origin")

# the release scripts are bash. On Windows that means Git for Windows' bash
# (next to git), not whatever `bash` is first on PATH, which can be WSL's
GIT_BASH := "(& { $d = Split-Path (Get-Command git).Source; while ($d -and -not (Test-Path (Join-Path $d 'bin\\bash.exe'))) { $d = Split-Path $d }; Join-Path $d 'bin\\bash.exe' })"

# Tag the version in package.json and push it, refusing to move an existing tag
[unix]
tag:
    tools/tag.sh {{ REMOTE }}

# Tag the version in package.json and push it, refusing to move an existing tag
[windows]
tag:
    & {{ GIT_BASH }} tools/tag.sh {{ REMOTE }}

# Preview the CHANGELOG section the release workflow puts in the release body
[unix]
notes *ARGS:
    tools/release-notes.sh {{ ARGS }}

# Preview the CHANGELOG section the release workflow puts in the release body
[windows]
notes *ARGS:
    & {{ GIT_BASH }} tools/release-notes.sh {{ ARGS }}

# After `just tag`: wait for CI, approve the staged npm release, then announce it
release *ARGS:
    node tools/release.mjs {{ ARGS }}

# Announce a release to DISCORD_WEBHOOK_URL (`just announce --dry-run` to preview)
announce *ARGS:
    node tools/discord-release.mjs {{ ARGS }}

# Pushing a `v*` tag only *stages* the release; it is promoted on npmjs.com.
# This publishes directly instead, which needs an npm OTP. `prepublishOnly`
# builds what the package ships, so neither path can upload an unbuilt module.

# Publish to npm, the last step of a release
publish:
    npm publish
