-- Haoshoku workspaces for Omarchy 4.6, one file for every desktop.
--
-- Omarchy owns the numbering: every monitor has its own workspaces 1-10
-- (default/hypr/monitor-workspaces.lua), so this module only decides which app
-- lives in which slot of which monitor. Monitors are told apart by where they
-- sit, left to right, never by connector name, which a dock renames between
-- plugs. haoshoku-gaming-workspace sorts monitors the same way (x, then name).

local M = {}

local PORTRAIT_LAYOUT = "haoshoku-portrait-rows"
local GAMING_SLOT = 4
local LAUNCH_GUARD_SECONDS = 10

-- Exact window classes per app. Matching is plain string equality: Lua
-- patterns would read the "-" in these classes as a quantifier.
local ROLES = {
  notion = { "brave-www.notion.so__-Default" },
  -- Only the dedicated instance; ordinary com.mitchellh.ghostty terminals
  -- (SUPER + RETURN) stay on whichever monitor opened them.
  ghostty = { "com.haoshoku.ws7" },
  t3code = { "com.t3tools.T3Code" },
  zed = { "dev.zed.Zed" },
  gaming = { "io.github.tsouth89.Omakade" },
  vesktop = { "vesktop" },
  teams = { "teams-for-linux" },
  telegram = { "TelegramDesktop", "org.telegram.desktop" },
}

-- Local slots per monitor role. Middle slot 3 is deliberately free.
local LEFT = { notion = 1, ghostty = 2 }
local MIDDLE = { t3code = 1, zed = 2, gaming = GAMING_SLOT }
local RIGHT = { vesktop = 1, teams = 2, telegram = 3 }
local SECOND = { t3code = 1, zed = 2, gaming = GAMING_SLOT, vesktop = 5, teams = 6, telegram = 7 }
local SINGLE = {
  t3code = 1, zed = 2, ghostty = 3, gaming = GAMING_SLOT,
  vesktop = 5, teams = 6, telegram = 7, notion = 8,
}

local function enabled()
  return o.workspaces ~= nil and o.workspaces.enabled ~= false and o.workspaces.workspace_id ~= nil
end

-- The monitors showing workspaces of their own, left to right. `gone` names a
-- monitor Hyprland may still list while it reports the monitor's removal.
function M.monitors(gone)
  local monitors = {}
  for _, monitor in ipairs(hl.get_monitors()) do
    if not monitor.is_mirror and not monitor.disabled and monitor.name ~= gone then
      monitors[#monitors + 1] = monitor
    end
  end
  table.sort(monitors, function(left, right)
    if (left.x or 0) ~= (right.x or 0) then
      return (left.x or 0) < (right.x or 0)
    end
    return left.name < right.name
  end)
  return monitors
end

-- Which slots each monitor owns. Three or more monitors use the leftmost,
-- middle and rightmost; fewer fold the middle and right roles together.
function M.assignments(monitors)
  local count = #monitors
  if count == 0 then
    return {}
  elseif count == 1 then
    return { { monitor = monitors[1], slots = SINGLE } }
  elseif count == 2 then
    return { { monitor = monitors[1], slots = LEFT }, { monitor = monitors[2], slots = SECOND } }
  end
  return {
    { monitor = monitors[1], slots = LEFT },
    { monitor = monitors[math.ceil(count / 2)], slots = MIDDLE },
    { monitor = monitors[count], slots = RIGHT },
  }
end

local function role_of(class)
  for role, classes in pairs(ROLES) do
    for _, candidate in ipairs(classes) do
      if candidate == class then
        return role
      end
    end
  end
end

-- The workspace id a role lives on now, or nil when no monitor owns it.
function M.target(role)
  if not enabled() then
    return nil
  end
  for _, assignment in ipairs(M.assignments(M.monitors())) do
    local slot = assignment.slots[role]
    if slot then
      return o.workspaces.workspace_id(assignment.monitor, slot)
    end
  end
end

-- Resolved when the window maps, so hotplug never leaves a stale target.
-- `follow = false` moves it without stealing focus.
hl.on("window.open", function(window)
  local id = window and M.target(role_of(window.class))
  if id then
    hl.dispatch(hl.dsp.window.move({ workspace = tostring(id), window = "address:" .. window.address, follow = false }))
  end
end)

-- Rows stacked top to bottom, for monitors turned on their side.
hl.layout.register(PORTRAIT_LAYOUT, {
  recalculate = function(ctx)
    local count = #ctx.targets
    if count == 0 then
      return
    end

    local gaps = hl.get_config("general.gaps_in")
    local visible_height = (ctx.area.h - (count - 1) * (gaps.top + gaps.bottom)) / count
    local y = ctx.area.y

    for index, target in ipairs(ctx.targets) do
      local height = visible_height
      if index > 1 then
        height = height + gaps.top
      end
      if index < count then
        height = height + gaps.bottom
      end

      target:place({ x = ctx.area.x, y = y, w = ctx.area.w, h = height })
      y = y + height
    end
  end,
})

-- Workspace ids each portrait rule covers, for the SUPER + L guard.
local portrait = {}
-- Hyprland merges a registration into the enabled rule with the same selector
-- and returns that shared rule, so a numeric selector may also carry a stock
-- or user rule (o.workspace_mode saves those). Haoshoku therefore never
-- disables numeric rules: it releases its slots by merging persistent = false.
-- Range selectors merge the same way, so portrait rows use a selector only
-- this module composes, the monitor's range on that monitor ("r[41-50]
-- m[DP-2]"), and may disable those rules. A user rule on the bare range, or on
-- any other selector, never shares their handle.
local pinned = {}
local portrait_rules = {}

-- Rebuild the rules for the monitors connected now. App slots stay persistent
-- on their owner; every slot of a monitor at an odd (quarter-turn) transform
-- gets the portrait rows without making its empty slots persistent.
function M.apply(gone)
  for _, rule in ipairs(portrait_rules) do
    if rule and rule.set_enabled then
      rule:set_enabled(false)
    end
  end
  portrait_rules, portrait = {}, {}

  local monitors = enabled() and M.monitors(gone) or {}
  local wanted = {}
  for _, assignment in ipairs(M.assignments(monitors)) do
    for _, slot in pairs(assignment.slots) do
      wanted[tostring(o.workspaces.workspace_id(assignment.monitor, slot))] = assignment.monitor.name
    end
  end
  for id in pairs(pinned) do
    if not wanted[id] then
      hl.workspace_rule({ workspace = id, persistent = false })
      pinned[id] = nil
    end
  end
  for id, monitor in pairs(wanted) do
    hl.workspace_rule({ workspace = id, monitor = monitor, persistent = true })
    pinned[id] = true
  end

  for _, monitor in ipairs(monitors) do
    if (monitor.transform or 0) % 2 == 1 then
      local first = o.workspaces.workspace_id(monitor, 1)
      local last = o.workspaces.workspace_id(monitor, 10)
      local selector = "r[" .. first .. "-" .. last .. "] m[" .. monitor.name .. "]"
      portrait_rules[#portrait_rules + 1] = hl.workspace_rule({ workspace = selector, layout = "lua:" .. PORTRAIT_LAYOUT })
      for id = first, last do
        portrait[tostring(id)] = true
      end
    end
  end
end

M.apply()
hl.on("config.reloaded", function() M.apply() end)
hl.on("monitor.added", function() M.apply() end)
hl.on("monitor.layout_changed", function() M.apply() end)
-- Hyprland reports a removal from inside the monitor's teardown, where
-- touching workspaces crashes it with mirrored outputs (see Omarchy's own
-- monitor-workspaces.lua), so rebuild once the teardown has returned.
hl.on("monitor.removed", function(monitor)
  local name = monitor and monitor.name
  hl.timer(function() M.apply(name) end, { type = "oneshot", timeout = 1 })
end)

-- Utility overlays: special workspaces whose apps are gathered on demand.
-- Classes compare exactly, as above; commands launch through uwsm-app.
local OVERLAYS = {
  ["1password"] = {
    { classes = { "com.onepassword.OnePassword", "1Password", "1password" }, command = "1password" },
  },
  music = { { classes = { "Spotify", "spotify" }, command = "spotify" } },
  communication = {
    { classes = { "Signal", "signal" }, command = "signal-desktop" },
    -- Brave Origin derives this class from the --app URL.
    {
      classes = { "brave-web.whatsapp.com__-Default" },
      command = "haoshoku-chromium-flux --app=https://web.whatsapp.com/",
    },
  },
  steam = { { classes = { "Steam", "steam" }, command = "steam" } },
  ["browser-flux"] = {
    { classes = { "chromium-flux" }, command = "haoshoku-chromium-flux" },
  },
  youtube = {
    { classes = { "brave-youtube.com__-Default" }, command = "haoshoku-chromium-flux --app=https://youtube.com/" },
  },
  netflix = {
    {
      classes = { "brave-www.netflix.com__-Default" },
      -- Separate profile so --disable-gpu starts its own process instead of
      -- joining the running GPU-enabled flux browser process.
      command = "brave-origin --user-data-dir=$HOME/.config/brave-haoshoku/netflix --disable-gpu --no-first-run --no-default-browser-check --app=https://www.netflix.com/",
    },
  },
  jiohotstar = {
    { classes = { "brave-www.jiohotstar.com__-Default" }, command = "haoshoku-chromium-flux --app=https://www.jiohotstar.com/" },
  },
  crunchyroll = {
    { classes = { "brave-www.crunchyroll.com__-Default" }, command = "haoshoku-chromium-flux --app=https://www.crunchyroll.com/" },
  },
  reanime = {
    { classes = { "brave-reanime.to__home-Default" }, command = "haoshoku-chromium-flux --app=https://reanime.to/home" },
  },
  twitch = {
    { classes = { "brave-www.twitch.tv__-Default" }, command = "haoshoku-chromium-flux --app=https://www.twitch.tv/" },
  },
  x = {
    { classes = { "brave-x.com__-Default" }, command = "haoshoku-chromium-flux --app=https://x.com/" },
  },
  assistants = {
    { classes = { "chatgpt" }, command = "codex-desktop" },
    { classes = { "com.anthropic.Claude" }, command = "claude-desktop" },
  },
  stash = {},
}

-- When each member was last launched, so a second press while the first
-- launch is still starting up does not start another copy.
local launched = {}

local function is_member(member, class)
  for _, candidate in ipairs(member.classes) do
    if candidate == class then
      return true
    end
  end
  return false
end

local function shown_on_focused_monitor(workspace_name)
  local workspace = hl.get_workspace(workspace_name)
  local focused = hl.get_active_monitor()
  return workspace ~= nil and workspace.visible == true and workspace.monitor ~= nil
    and focused ~= nil and workspace.monitor.name == focused.name
end

-- Press once to gather and show the overlay, again to hide it. Hiding never
-- moves or launches anything. Showing pulls members mapped elsewhere in
-- silently and launches only the ones genuinely missing.
function M.overlay(name)
  local target = "special:" .. name
  return function()
    if shown_on_focused_monitor(target) then
      hl.dispatch(hl.dsp.workspace.toggle_special(name))
      return
    end

    local windows = hl.get_windows()
    for index, member in ipairs(OVERLAYS[name]) do
      local mapped = false
      for _, window in ipairs(windows) do
        if is_member(member, window.class) then
          mapped = true
          if not (window.workspace and window.workspace.name == target) then
            hl.dispatch(hl.dsp.window.move({ workspace = target, window = "address:" .. window.address, follow = false }))
          end
        end
      end

      local key = name .. ":" .. index
      local in_flight = launched[key] and os.time() - launched[key] < LAUNCH_GUARD_SECONDS
      if not mapped and not in_flight then
        launched[key] = os.time()
        hl.exec_cmd("[workspace " .. target .. " silent] " .. o.launch(member.command))
      end
    end

    hl.dispatch(hl.dsp.workspace.toggle_special(name))
  end
end

-- Members launched from elsewhere (Walker, a link) still land in their overlay.
o.window("^[Ss]team$", { workspace = "special:steam silent", tile = true })
o.window("^chromium-flux$", { workspace = "special:browser-flux" })
o.window("^brave-youtube\\.com__-Default$", { workspace = "special:youtube" })
o.window("^brave-www\\.netflix\\.com__-Default$", { workspace = "special:netflix" })
o.window("^brave-www\\.jiohotstar\\.com__-Default$", { workspace = "special:jiohotstar" })
o.window("^brave-www\\.crunchyroll\\.com__-Default$", { workspace = "special:crunchyroll" })
o.window("^brave-reanime\\.to__home-Default$", { workspace = "special:reanime" })
o.window("^brave-www\\.twitch\\.tv__-Default$", { workspace = "special:twitch" })
o.window("^brave-x\\.com__-Default$", { workspace = "special:x" })
o.window("^chatgpt$", { workspace = "special:assistants silent" })
o.window("^com\\.anthropic\\.Claude$", { workspace = "special:assistants silent" })
o.window("^(com\\.onepassword\\.OnePassword|1[Pp]assword)$", { workspace = "special:1password" })
o.window("^[Ss]potify$", { workspace = "special:music" })
o.window("^([Ss]ignal|brave-web\\.whatsapp\\.com__-Default)$", { workspace = "special:communication" })

-- A file dialog opened from a revealed overlay would open tiled on the normal
-- workspace underneath and stay hidden behind it. Pinning a floating window
-- draws it above whichever workspace is showing, special ones included. Only
-- the GTK portal and the Files chooser are pinned; ordinary Files windows
-- (class folio) stay tiled.
o.window("^xdg-desktop-portal-gtk$", { float = true, pin = true, center = true })
o.window("^folio-chooser$", { float = true, pin = true, center = true })
o.window("^com\\.jankeesvw\\.OmarchyMeetingRecorder$", { float = true, size = { 480, 700 }, center = true })

-- Each overlay reclaims a stock chord with o.rebind; the stock action moves to
-- SUPER + CTRL + SHIFT + the same key where it is worth keeping.
o.rebind("SUPER + O", "1Password overlay", M.overlay("1password"))
o.bind("SUPER + CTRL + SHIFT + O", "Pop window out (float & pin)", "omarchy-hyprland-window-pop")
o.rebind("SUPER + M", "Music overlay", M.overlay("music"))
o.rebind("SUPER + G", "Communication overlay", M.overlay("communication"))
o.bind("SUPER + CTRL + SHIFT + G", "Toggle window grouping", hl.dsp.group.toggle())
o.rebind("SUPER + S", "Steam overlay", M.overlay("steam"))
o.bind("SUPER + B", "Browser overlay", M.overlay("browser-flux"))
o.bind("SUPER + Y", "YouTube overlay", M.overlay("youtube"))
o.bind("SUPER + N", "Netflix overlay", M.overlay("netflix"))
o.rebind("SUPER + J", "JioHotstar overlay", M.overlay("jiohotstar"))
o.bind("SUPER + CTRL + SHIFT + J", "Toggle window split", hl.dsp.layout("togglesplit"))
o.bind("SUPER + R", "Crunchyroll overlay", M.overlay("crunchyroll"))
o.rebind("SUPER + F", "Re:ANIME overlay", M.overlay("reanime"))
o.bind("SUPER + CTRL + SHIFT + F", "Full screen", hl.dsp.window.fullscreen({ mode = "fullscreen" }))
o.rebind("SUPER + SHIFT + T", "Twitch overlay", M.overlay("twitch"))
o.rebind("SUPER + SHIFT + X", "X overlay", M.overlay("x"))
o.rebind("SUPER + I", "AI assistants overlay", M.overlay("assistants"))
o.bind("SUPER + CTRL + SHIFT + S", "Toggle scratchpad", hl.dsp.workspace.toggle_special("scratchpad"))
o.rebind("SUPER + ALT + S", "Stash overlay", M.overlay("stash"))
o.rebind("SUPER + SHIFT + S", "Stash focused window", hl.dsp.window.move({ workspace = "special:stash", follow = false }))

-- Portrait rows are the layout of a monitor on its side; cycling layouts
-- there would only undo them.
o.rebind("SUPER + L", "Cycle workspace layout", function()
  local workspace = hl.get_active_workspace()
  if workspace and portrait[tostring(workspace.id)] then
    return
  end
  hl.exec_cmd("omarchy-hyprland-workspace-layout-toggle")
end)

local function focus_monitor(position)
  local monitors = M.monitors()
  local count = #monitors
  if count > 0 then
    local index = ({ 1, math.ceil(count / 2), count })[position]
    hl.dispatch(hl.dsp.focus({ monitor = monitors[index].name }))
  end
end

o.bind("SUPER + CTRL + F1", "Focus leftmost monitor", function() focus_monitor(1) end)
o.bind("SUPER + CTRL + F2", "Focus middle monitor", function() focus_monitor(2) end)
o.bind("SUPER + CTRL + F3", "Focus rightmost monitor", function() focus_monitor(3) end)

o.bind("SUPER + T", "T3 Code", o.launch_sole("^com\\.t3tools\\.T3Code$", "t3code"))
-- bindings.lua unbinds SUPER + SHIFT + G; hyprland.lua requires it first, so
-- this later bind owns the chord.
-- The description doubles as the cutover signal: haoshoku-gaming-workspace
-- reads the live binds and uses slot 4 only once this module is loaded.
o.bind("SUPER + SHIFT + G", "Toggle gaming slot 4", "haoshoku-gaming-workspace toggle")

o.exec_on_start("haoshoku-default-browser")
-- Hyprland does not process XDG autostart, so
-- /etc/xdg/autostart/org.kde.kdeconnect.daemon.desktop never fires. Start explicitly
-- instead of relying on incidental D-Bus activation for phone sync after login.
o.exec_on_start("/usr/bin/kdeconnectd")
-- Steam lives in special:steam (SUPER + S) and autostarts silently there at login; Omakade opens on gaming slot 4 (SUPER + SHIFT + G).
o.exec_on_start("[workspace special:steam silent] uwsm-app -- steam")
o.launch_on_start("t3code")
o.launch_on_start("Telegram")
o.launch_on_start("vesktop")
o.launch_on_start("teams-for-linux")
o.launch_on_start("haoshoku-chromium-flux --app=https://www.notion.so/")
o.launch_on_start("ghostty --class=com.haoshoku.ws7")

return M
