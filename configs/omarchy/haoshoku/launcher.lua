-- Leave both stock chords alone if the launcher has been removed. The toggle
-- script also falls back to the Omarchy menu if the service fails after load.
local bin = os.getenv("HOME") .. "/.local/bin/"
if not o.cmd_present(bin .. "vicinae") or not o.cmd_present(bin .. "haoshoku-vicinae-toggle") then
  return
end

o.rebind("SUPER + SPACE", "Vicinae", 'exec "$HOME/.local/bin/haoshoku-vicinae-toggle"')
o.rebind("SUPER + ALT + SPACE", "Omarchy menu", { menu = "root" })
