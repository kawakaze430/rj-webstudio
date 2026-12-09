#!/usr/bin/env bash
set -euo pipefail
if git ls-files --stage | awk '$1 == "160000" { found = 1 } END { exit !found }'; then
  echo "Gitlinks are forbidden in the standalone tree" >&2
  exit 1
fi
if [[ -n "$(git ls-files -- ':(glob)**/.gitmodules' .gitmodules)" ]]; then
  echo "A tracked submodule configuration exists" >&2
  exit 1
fi
if git grep -Il -e 'private[-]src' -e 'webstudio[-]private' -e '^version https://git-lfs[.]github[.]com/spec/v1$'; then
  echo "The standalone tree contains private source references or LFS stubs" >&2
  exit 1
fi
