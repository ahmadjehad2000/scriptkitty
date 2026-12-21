# scriptkitty demo (https://github.com/charmbracelet/vhs). From the repository root, after `npm run build`:
#
#   vhs demo/demo.tape
#
# It starts the fake registry (demo/serve.mjs) on 127.0.0.1:14873 and builds a throwaway git repository
# (demo/setup.mjs) in a temporary directory. Nothing is installed and no package code runs.
# @kitty-fixture/fluffy is approved by name in package.json#allowScripts. Its 1.0.0 has no install script; the
# `bump` branch moves it to 1.0.1, which gains `postinstall: node setup.js`.

Output demo/scriptkitty.gif

Require node
Require git

Set Shell "bash"
Set FontSize 16
Set Width 1400
Set Height 560
Set Padding 24
Set TypingSpeed 30ms
Set Framerate 20
Set PlaybackSpeed 1.0

Hide
Type `export SK_REPO="$PWD" XDG_CACHE_HOME="$(mktemp -d)" NPM_CONFIG_USERCONFIG=/dev/null PS1='\[\e[35m\]$\[\e[0m\] '`
Enter
Type `node demo/serve.mjs 2>/dev/null & D="$(mktemp -d)/app" && node demo/setup.mjs "$D" && cd "$D"`
Enter
Type `scriptkitty() { node "$SK_REPO/bin/scriptkitty.js" "$@"; }; sleep 0.5; clear`
Enter
Sleep 1s
Show

Type "grep -A3 allowScripts package.json   # approved by name"
Sleep 300ms
Enter
Sleep 1.5s

Type "scriptkitty check"
Sleep 300ms
Enter
Sleep 2s

Type "git checkout -q bump   # fluffy 1.0.0 -> 1.0.1"
Sleep 300ms
Enter
Sleep 1s

Type "scriptkitty check --base main"
Sleep 300ms
Enter
Sleep 3s

Type "scriptkitty explain @kitty-fixture/fluffy"
Sleep 300ms
Enter
Sleep 3.5s

Hide
Type "kill %1"
Enter
