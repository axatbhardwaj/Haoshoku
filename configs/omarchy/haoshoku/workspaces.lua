-- Haoshoku workspaces for Omarchy 4.6, one file for every desktop.
--
-- Omarchy owns the numbering: every monitor has its own workspaces 1-10
-- (default/hypr/monitor-workspaces.lua), so this module only decides which app
-- lives in which slot of which monitor. Monitors are told apart by where they
-- sit, left to right, never by connector name, which a dock renames between
-- plugs. haoshoku-gaming-workspace sorts monitors the same way (x, then name).

local M = {}

local PORTRAIT_LAYOUT = "haoshoku-portrait-rows"
local GAMING_SLOT = 2
local T3_SIDE_SLOT = 3
local PRIMARY_SLOTS = 7
local SIDE_SLOTS = 5
local LAUNCH_GUARD_MS = 10000
-- T3 Code ships as an AppImage with this launcher entry and no t3code
-- command on PATH; uwsm-app launches entries by their .desktop ID.
local T3_LAUNCH = "t3code.desktop"

-- Exact window classes per app. Matching is plain string equality: Lua
-- patterns would read the "-" in these classes as a quantifier.
local ROLES = {
  notion = { "notion" },
  -- Only the dedicated instance; ordinary com.mitchellh.ghostty terminals
  -- (SUPER + RETURN) stay on whichever monitor opened them.
  ghostty = { "com.haoshoku.ws7" },
  t3code = { "com.t3tools.T3Code" },
  zed = { "dev.zed.Zed" },
  gaming = { "io.github.tsouth89.Omakade" },
  vesktop = { "vesktop" },
  teams = { "teams-for-linux" },
}

-- What a number key launches when a role has no window. Apps that also start
-- at login use the same command there, which is how the guard knows them.
local LAUNCHES = {
  notion = "notion-desktop",
  ghostty = "ghostty --class=com.haoshoku.ws7",
  t3code = T3_LAUNCH,
  zed = "zeditor",
  gaming = "omakade",
  vesktop = "vesktop",
  teams = "teams-for-linux",
}

-- Launches still starting up, by role or overlay member, so a second press
-- does not start another copy. Each lasts ten seconds unless a window of the
-- role opens first; a timer only ends the launch it was set for.
local launched = {}

-- Where a launched role was asked to open, as a function finding the workspace.
-- Kept until its window opens, however long the app takes to start.
local requested = {}

local function mark_launched(key)
  local launch = {}
  launched[key] = launch
  hl.timer(function()
    if launched[key] == launch then
      launched[key] = nil
    end
  end, { type = "oneshot", timeout = LAUNCH_GUARD_MS })
end

-- Local slots per monitor role. Primary monitor pins 1-7; side monitors pin 1-5.
local LEFT = { notion = 1, ghostty = 2 }
local MIDDLE = { t3code = 1, gaming = GAMING_SLOT, zed = 3 }
local RIGHT = { vesktop = 1, teams = 2 }
local DUAL_PRIMARY = { t3code = 1, gaming = GAMING_SLOT, zed = 3, ghostty = 4 }
local DUAL_SECONDARY = { vesktop = 1, teams = 2, notion = 3 }
local SINGLE = {
  t3code = 1, gaming = GAMING_SLOT, zed = 3, ghostty = 4,
  vesktop = 5, teams = 6, notion = 7,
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
-- middle (primary, 1-7) and rightmost; two monitors use primary (1-7) + secondary (1-5).
function M.assignments(monitors)
  local count = #monitors
  if count == 0 then
    return {}
  elseif count == 1 then
    return { { monitor = monitors[1], slots = SINGLE, persistent = PRIMARY_SLOTS } }
  elseif count == 2 then
    return {
      { monitor = monitors[1], slots = DUAL_PRIMARY, persistent = PRIMARY_SLOTS },
      { monitor = monitors[2], slots = DUAL_SECONDARY, persistent = SIDE_SLOTS },
    }
  end
  return {
    { monitor = monitors[1], slots = LEFT, persistent = SIDE_SLOTS },
    { monitor = monitors[math.ceil(count / 2)], slots = MIDDLE, persistent = PRIMARY_SLOTS },
    { monitor = monitors[count], slots = RIGHT, persistent = SIDE_SLOTS },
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
  local role = window and role_of(window.class)
  if not role then
    return
  end
  local target = requested[role]
  launched[role], requested[role] = nil, nil
  local id = (target and target()) or M.target(role)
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
    for slot = 1, assignment.persistent do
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
-- Also re-apply after a short delay when monitors arrive or rearrange so a
-- slow-waking DisplayPort output settles after Omarchy assigns its block.
hl.on("monitor.added", function()
  M.apply()
  hl.timer(function() M.apply() end, { type = "oneshot", timeout = 1 })
end)
hl.on("monitor.layout_changed", function()
  M.apply()
  hl.timer(function() M.apply() end, { type = "oneshot", timeout = 1 })
end)
-- resize_on_border also makes a floating window's hitbox reach past its monitor.
-- With a fullscreen game under an overlay, moving the pointer to the next
-- monitor crosses that strip, focuses the game and hides the overlay. Border
-- resizing is therefore off while any special workspace is showing.
-- The setting is read when an overlay shows, because config loaded after this
-- module may change it, and restored only if this module turned it off.
local border_resize_suppressed = false

local function overlay_showing()
  for _, monitor in ipairs(hl.get_monitors()) do
    if monitor.active_special_workspace then
      return true
    end
  end
  return false
end

local function sync_border_resize()
  local showing = overlay_showing()
  if showing and not border_resize_suppressed and hl.get_config("general.resize_on_border") == true then
    border_resize_suppressed = true
    hl.config({ general = { resize_on_border = false } })
  elseif not showing and border_resize_suppressed then
    border_resize_suppressed = false
    hl.config({ general = { resize_on_border = true } })
  end
end

hl.on("workspace.special_active", sync_border_resize)
-- A reload restores the configured value while an overlay may still be showing.
hl.on("config.reloaded", function()
  border_resize_suppressed = false
  sync_border_resize()
end)
-- Hyprland reports a removal from inside the monitor's teardown, where
-- touching workspaces crashes it with mirrored outputs (see Omarchy's own
-- monitor-workspaces.lua), so rebuild once the teardown has returned.
hl.on("monitor.removed", function(monitor)
  local name = monitor and monitor.name
  hl.timer(function()
    M.apply(name)
    -- Unplugging the only monitor drops its overlay without a special_active event.
    sync_border_resize()
  end, { type = "oneshot", timeout = 1 })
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
    { classes = { "TelegramDesktop", "org.telegram.desktop" }, command = "Telegram" },
  },
  steam = { { classes = { "Steam", "steam" }, command = "steam" } },
  ["browser-flux"] = {
    { classes = { "ardia" }, command = "ardia" },
  },
  jiohotstar = {
    { classes = { "brave-www.jiohotstar.com__-Default" }, command = "haoshoku-chromium-flux --app=https://www.jiohotstar.com/" },
  },
  reanime = {
    { classes = { "brave-reanime.to__home-Default" }, command = "haoshoku-chromium-flux --app=https://reanime.to/home" },
  },
  fancode = {
    { classes = { "brave-www.fancode.com__-Default" }, command = "haoshoku-chromium-flux --app=https://www.fancode.com/" },
  },
  twitch = {
    { classes = { "brave-www.twitch.tv__-Default" }, command = "haoshoku-chromium-flux --app=https://www.twitch.tv/" },
  },
  assistants = {
    { classes = { "chatgpt" }, command = "codex-desktop" },
    { classes = { "com.anthropic.Claude" }, command = "claude-desktop" },
    { classes = { "Antigravity", "antigravity" }, command = "antigravity" },
  },
  stash = {},
}

local function is_member(member, class)
  for _, candidate in ipairs(member.classes) do
    if candidate == class then
      return true
    end
  end
  return false
end

local function shown_on_monitor(workspace_name, monitor)
  local workspace = hl.get_workspace(workspace_name)
  return workspace ~= nil and workspace.visible == true and workspace.monitor ~= nil
    and monitor ~= nil and workspace.monitor.name == monitor.name
end

local function rightmost_monitor()
  local monitors = M.monitors()
  return #monitors > 0 and monitors[#monitors] or nil
end

local function portrait_monitor()
  for _, monitor in ipairs(M.monitors()) do
    if (monitor.transform or 0) % 2 == 1 then
      return monitor
    end
  end
  return nil
end

local function target_monitor(preference, focused)
  if preference == "rightmost" then
    return rightmost_monitor() or focused
  elseif preference == "portrait" then
    return portrait_monitor() or focused
  end
  return focused
end

-- Arrange mapped windows inside an ordered scrolling overlay to match the
-- declaration order in OVERLAYS[name] from left to right.
local function order_overlay(name)
  local members = OVERLAYS[name]
  if not members or #members < 2 then
    return
  end
  local target = "special:" .. name
  local items = {}
  for _, window in ipairs(hl.get_windows()) do
    if window.workspace and window.workspace.name == target and window.at and window.at.x ~= nil then
      for rank, member in ipairs(members) do
        if is_member(member, window.class) then
          items[#items + 1] = { window = window, rank = rank, x = window.at.x }
          break
        end
      end
    end
  end
  table.sort(items, function(a, b) return a.x < b.x end)
  for i = 2, #items do
    local j = i
    while j > 1 and items[j - 1].rank > items[j].rank do
      hl.dispatch(hl.dsp.focus({ window = "address:" .. items[j].window.address }))
      hl.dispatch(hl.dsp.window.swap({ direction = "l" }))
      items[j - 1], items[j] = items[j], items[j - 1]
      j = j - 1
    end
  end
end

-- Press once to gather and show the overlay, again to hide it. Hiding never
-- moves or launches anything. Showing pulls members mapped elsewhere in
-- silently and launches only the ones genuinely missing.
-- When options.monitor == "rightmost", the overlay always targets the rightmost
-- monitor (secondary on 2 monitors, only monitor on 1): pressing while visible
-- there from another monitor focuses it; pressing again hides it.
-- When options.ordered == true, mapped members are sorted left-to-right to
-- match OVERLAYS[name] order.
function M.overlay(name, options)
  local target = "special:" .. name
  local monitor_pref = options and options.monitor
  local ordered = options and options.ordered == true
  return function()
    local focused = hl.get_active_monitor()
    local dest = target_monitor(monitor_pref, focused)
    if shown_on_monitor(target, dest) then
      if dest and focused and dest.name ~= focused.name then
        hl.dispatch(hl.dsp.focus({ monitor = dest.name }))
      else
        hl.dispatch(hl.dsp.workspace.toggle_special(name))
      end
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
      if not mapped and not launched[key] then
        mark_launched(key)
        hl.exec_cmd("[workspace " .. target .. " silent] " .. o.launch(member.command))
      end
    end

    if dest and (not focused or dest.name ~= focused.name) then
      hl.dispatch(hl.dsp.focus({ monitor = dest.name }))
    end
    hl.dispatch(hl.dsp.workspace.toggle_special(name))
    if ordered then
      order_overlay(name)
    end
  end
end

-- Members launched from elsewhere (Walker, a link) still land in their overlay.
-- Steam secondary windows (dialogs, Properties, Friends List) float like
-- Omarchy's steam.lua; only the main Steam window tiles. Never center them:
-- Steam menus and hover tooltips share class "steam" and must stay at the pointer.
o.window("^[Ss]team$", { workspace = "special:steam silent", float = true })
o.window("^SteamWebhelper$", { workspace = "special:steam", float = true })
o.window({ class = "^[Ss]team$", title = "^Steam$" }, { workspace = "special:steam silent", tile = true })
o.window("^ardia$", { workspace = "special:browser-flux" })
o.window("^brave-www\\.jiohotstar\\.com__-Default$", { workspace = "special:jiohotstar" })
o.window("^brave-reanime\\.to__home-Default$", { workspace = "special:reanime" })
o.window("^brave-www\\.fancode\\.com__-Default$", { workspace = "special:fancode" })
o.window("^brave-www\\.twitch\\.tv__-Default$", { workspace = "special:twitch" })
o.window("^chatgpt$", { workspace = "special:assistants silent" })
o.window("^com\\.anthropic\\.Claude$", { workspace = "special:assistants silent" })
o.window("^[Aa]ntigravity$", { workspace = "special:assistants silent" })
o.window("^(com\\.onepassword\\.OnePassword|1[Pp]assword)$", { workspace = "special:1password" })
o.window("^[Ss]potify$", { workspace = "special:music" })
o.window("^([Ss]ignal|brave-web\\.whatsapp\\.com__-Default|TelegramDesktop|org\\.telegram\\.desktop)$", { workspace = "special:communication" })

-- Aurora glass overrides looknfeel.lua. Keep streaming last so video stays opaque.
-- Ardia stays opaque: its Wayland subsurface set_opaque_region leaves a
-- translucent strip when the sidebar collapses under < 1.0 opacity.
o.window("^(ardia|ardia-little)$", { opacity = "1 override 1 override" })
o.window("^brave-.*__-Default$", { opacity = "0.88 override 0.84 override" })
o.window("^(brave-www\\.jiohotstar\\.com__-Default|brave-reanime\\.to__home-Default|brave-www\\.fancode\\.com__-Default|brave-www\\.twitch\\.tv__-Default)$", { opacity = "1 override 1 override" })

hl.workspace_rule({ workspace = "special:communication", layout = "scrolling" })
hl.workspace_rule({ workspace = "special:assistants", layout = "scrolling" })
hl.workspace_rule({ workspace = "special:stash", layout = "scrolling" })
hl.workspace_rule({ workspace = "special:browser-flux", layout = "scrolling" })

-- A file dialog opened from a revealed overlay would open tiled on the normal
-- workspace underneath and stay hidden behind it. Pinning a floating window
-- draws it above whichever workspace is showing, special ones included. Only
-- the GTK portal and the Files chooser are pinned; ordinary Files windows
-- (class folio) stay tiled.
o.window("^xdg-desktop-portal-gtk$", { float = true, pin = true, center = true })
o.window("^folio-chooser$", { float = true, pin = true, center = true })
o.window("^com\\.jankeesvw\\.OmarchyMeetingRecorder$", { float = true, size = { 480, 700 }, center = true })

local function overlay_of(class)
  for name, members in pairs(OVERLAYS) do
    for _, member in ipairs(members) do
      if is_member(member, class) then
        return "special:" .. name
      end
    end
  end
end

local function read_proc(pid, file_name)
  local file = io.open("/proc/" .. tostring(pid) .. "/" .. file_name, "rb")
  if not file then
    return nil
  end
  local content = file:read("*a")
  file:close()
  return content
end

local function parent_pid(pid)
  local stat = pid and pid > 1 and read_proc(pid, "stat")
  return stat and tonumber(stat:match("^%d+ %(.*%) %S+ (%d+)%s")) or nil
end

-- Games keep the process-tree watcher in haoshoku-gaming-workspace.
local function is_game_window(window)
  local class = window.class or ""
  local app_id = class:sub(11)
  if class == "steam_proton" or class == "gamescope"
    or (class:sub(1, 10) == "steam_app_" and app_id ~= "" and app_id:match("^%d+$") ~= nil) then
    return true
  end
  if o.has_tag and (o.has_tag(window, "game") or o.has_tag(window, "steam-game")) then
    return true
  end
  -- XWayland windows report pid 0 when XRes cannot supply one.
  local env = window.pid and window.pid > 0 and read_proc(window.pid, "environ")
  local game_id = env and ("\0" .. env):match("%zSteamGameId=(%d+)%z")
  return game_id and game_id:match("[1-9]") ~= nil or false
end

-- A workspace rule's default_name relabels workspace.name ("Flux"); the
-- canonical address ("special:browser-flux") and the typed flag stay put.
local function workspace_address(workspace)
  return workspace and (workspace.addressable_name or workspace.name) or nil
end

local function is_special_workspace(workspace)
  if not workspace then
    return false
  end
  if workspace.special ~= nil then
    return workspace.special == true
  end
  local address = workspace_address(workspace)
  return address ~= nil and address:sub(1, 8) == "special:"
end

-- The canonical address and live state of a revealed special workspace.
local function visible_special(workspace)
  local address = workspace_address(workspace)
  if not is_special_workspace(workspace) or workspace.visible == false or not address or address == "" then
    return nil
  end
  local live = (workspace.visible == true and workspace) or hl.get_workspace(address)
  if live and live.visible == true then
    return address, live
  end
end

local function monitor_name(window)
  return (window.monitor and window.monitor.name)
    or (window.workspace and window.workspace.monitor and window.workspace.monitor.name)
end

-- The visible special workspace of another window in the same process family.
-- One browser process can own overlays revealed on several monitors; then only
-- the one on the popup's own monitor qualifies, and an ambiguous popup stays put.
local function owner_special(window)
  local pid = window.pid
  if not pid or pid <= 1 then
    return nil
  end
  local ppid = parent_pid(pid)
  local owners, count = {}, 0
  for _, other in ipairs(hl.get_windows()) do
    local name, workspace
    if other.address ~= window.address and other.pid and other.pid > 1
      and owners[workspace_address(other.workspace)] == nil then
      name, workspace = visible_special(other.workspace)
    end
    if name and (other.pid == pid or other.pid == ppid or parent_pid(other.pid) == pid) then
      owners[name] = (workspace.monitor and workspace.monitor.name) or monitor_name(other) or false
      count = count + 1
    end
  end
  if count <= 1 then
    return (next(owners))
  end
  local here = monitor_name(window)
  local found
  for name, monitor in pairs(owners) do
    if here and monitor == here then
      if found then
        return nil
      end
      found = name
    end
  end
  return found
end

-- Popups and dialogs from an app in a revealed overlay would otherwise open
-- on the normal workspace underneath it. Move them onto that overlay and focus
-- them; a hidden overlay never steals focus. Windows already on a special
-- workspace, and untitled popups (Steam hover tooltips and menus), are left
-- alone: focusing them warps the cursor away from the pointer. Cheap guards run
-- before the game check, which reads /proc.
hl.on("window.open", function(window)
  if not window or not window.address or window.pinned or not window.title or window.title == "" then
    return
  end
  -- Little Ardia is an independent quick popup even when it shares Ardia's pid.
  if window.class == "ardia-little" or is_special_workspace(window.workspace)
    or role_of(window.class) or overlay_of(window.class) or is_game_window(window) then
    return
  end
  local address = "address:" .. window.address
  local owner = owner_special(window)
  if owner then
    hl.dispatch(hl.dsp.window.move({ workspace = owner, window = address, follow = false }))
    hl.dispatch(hl.dsp.focus({ window = address }))
  end
end)

-- Each overlay reclaims a stock chord with o.rebind; the stock action moves to
-- SUPER + CTRL + SHIFT + the same key where it is worth keeping.
o.rebind("SUPER + O", "1Password overlay", M.overlay("1password"))
o.bind("SUPER + CTRL + SHIFT + O", "Pop window out (float & pin)", "omarchy-hyprland-window-pop")
o.rebind("SUPER + M", "Music overlay", M.overlay("music", { monitor = "portrait" }))
o.rebind("SUPER + G", "Communication overlay", M.overlay("communication", { monitor = "rightmost", ordered = true }))
o.bind("SUPER + CTRL + SHIFT + G", "Toggle window grouping", hl.dsp.group.toggle())
o.rebind("SUPER + S", "Steam overlay", M.overlay("steam"))
o.bind("SUPER + B", "Browser overlay", M.overlay("browser-flux"))
o.rebind("SUPER + J", "JioHotstar overlay", M.overlay("jiohotstar"))
o.bind("SUPER + CTRL + SHIFT + J", "Toggle window split", hl.dsp.layout("togglesplit"))
o.bind("SUPER + R", "Re:ANIME overlay", M.overlay("reanime"))
o.rebind("SUPER + F", "FanCode overlay", M.overlay("fancode"))
o.bind("SUPER + CTRL + SHIFT + F", "Full screen", hl.dsp.window.fullscreen({ mode = "fullscreen" }))
o.rebind("SUPER + SHIFT + T", "Twitch overlay", M.overlay("twitch"))
o.rebind("SUPER + I", "AI assistants overlay", M.overlay("assistants", { ordered = true }))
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

-- T3 Code's side workspace on a monitor, unless that is its own workspace.
local function t3_side(monitor)
  local id = monitor and o.workspaces.workspace_id(monitor, T3_SIDE_SLOT)
  return id ~= M.target("t3code") and id or nil
end

local function summon_t3(target_id)
  local target_str = tostring(target_id)
  for _, window in ipairs(hl.get_windows()) do
    if window.class == "com.t3tools.T3Code" then
      if not (window.workspace and tostring(window.workspace.id) == target_str) then
        hl.dispatch(hl.dsp.window.move({ workspace = target_str, window = "address:" .. window.address, follow = false }))
      end
    end
  end
end

hl.on("workspace.active", function(workspace)
  if not workspace or workspace.id == nil or not enabled() then
    return
  end
  local portrait_id = t3_side(portrait_monitor())
  if portrait_id and (workspace.id == portrait_id or workspace.id == M.target("t3code")) then
    summon_t3(workspace.id)
  end
end)

-- The role whose app lives in a slot of this monitor, if any.
local function role_in_slot(monitor, slot)
  for _, assignment in ipairs(M.assignments(M.monitors())) do
    if assignment.monitor.name == monitor.name then
      for role, role_slot in pairs(assignment.slots) do
        if role_slot == slot then
          return role
        end
      end
    end
  end
end

-- The last used window has the lowest focus_history_id; one never focused has -1.
local function most_recent(windows)
  local recent, lowest
  for _, window in ipairs(windows) do
    local rank = window.focus_history_id or -1
    if rank < 0 then
      rank = math.huge
    end
    if not recent or rank < lowest then
      recent, lowest = window, rank
    end
  end
  return recent
end

-- Make sure the app of a role is on its workspace: focus it there, or bring
-- its windows over, or launch it. A running game keeps the gaming workspace.
-- `target` finds the workspace again once a launched window opens; without it
-- the window goes to the role's own.
local function open_or_bring(role, id, target)
  local here, away = {}, {}
  for _, window in ipairs(hl.get_windows()) do
    local on_workspace = window.workspace ~= nil and window.workspace.id == id
    if role == "gaming" and on_workspace and is_game_window(window) then
      return
    end
    if role_of(window.class) == role then
      table.insert(on_workspace and here or away, window)
    end
  end

  if #here > 0 then
    local active = hl.get_active_window()
    if not (active and active.workspace and active.workspace.id == id and role_of(active.class) == role) then
      hl.dispatch(hl.dsp.focus({ window = "address:" .. most_recent(here).address }))
    end
  elseif #away > 0 then
    local recent = most_recent(away).address
    for _, window in ipairs(away) do
      hl.dispatch(hl.dsp.window.move({ workspace = tostring(id), window = "address:" .. window.address, follow = false }))
    end
    hl.dispatch(hl.dsp.focus({ window = "address:" .. recent }))
  else
    if not launched[role] then
      mark_launched(role)
      hl.exec_cmd(o.launch(LAUNCHES[role]))
    end
    requested[role] = target
  end
end

-- A number key: Omarchy's own switch first, then the app of that slot on the
-- focused monitor. Only a deliberate press does this; scrolling, Tab and bar
-- clicks just switch. The keybindings menu replays the bind by its expression.
-- Omarchy keeps every action it hands out, so each slot reuses one of each.
local number_actions = {}

function M.go_to(slot)
  if number_actions[slot] then
    return number_actions[slot]
  end
  local switch
  local function go()
    switch = switch or o.workspaces.focus(slot)
    switch()
    local monitor = enabled() and hl.get_active_monitor()
    local role = monitor and role_in_slot(monitor, slot)
    if role then
      open_or_bring(role, o.workspaces.workspace_id(monitor, slot))
    end
  end
  o.bind_expressions[go] = 'require("hypr.haoshoku.workspaces").go_to(' .. slot .. ")"
  number_actions[slot] = go
  return go
end

o.rebind("SUPER + code:10", "Switch to workspace 1 and its app", M.go_to(1))
o.rebind("SUPER + code:11", "Switch to workspace 2 and its app", M.go_to(2))
o.rebind("SUPER + code:12", "Switch to workspace 3 and its app", M.go_to(3))
o.rebind("SUPER + code:13", "Switch to workspace 4 and its app", M.go_to(4))
o.rebind("SUPER + code:14", "Switch to workspace 5 and its app", M.go_to(5))
o.rebind("SUPER + code:15", "Switch to workspace 6 and its app", M.go_to(6))
o.rebind("SUPER + code:16", "Switch to workspace 7 and its app", M.go_to(7))

-- Bring T3 Code to the middle monitor, or to the leftmost one.
local function t3_action(name, target)
  local function bring()
    local id = target()
    if not id then
      hl.exec_cmd(o.launch_sole("^com\\.t3tools\\.T3Code$", T3_LAUNCH))
      return
    end
    hl.dispatch(hl.dsp.focus({ workspace = tostring(id) }))
    open_or_bring("t3code", id, target)
  end
  o.bind_expressions[bring] = 'require("hypr.haoshoku.workspaces").' .. name
  return bring
end

M.t3_middle = t3_action("t3_middle", function() return M.target("t3code") end)
-- With fewer than three monitors the leftmost already is T3 Code's own.
M.t3_left = t3_action("t3_left", function()
  local monitors = enabled() and M.monitors() or {}
  return #monitors >= 3 and t3_side(monitors[1]) or M.target("t3code")
end)

o.bind("SUPER + T", "T3 Code on the middle monitor", M.t3_middle)
o.bind("SUPER + ALT + T", "T3 Code on the leftmost monitor", M.t3_left)

-- bindings.lua unbinds SUPER + SHIFT + G; hyprland.lua requires it first, so
-- this later bind owns the chord.
-- The description doubles as the cutover signal: haoshoku-gaming-workspace
-- reads the live binds and uses slot 2 only once this module is loaded.
o.bind("SUPER + SHIFT + G", "Toggle gaming slot 2", "haoshoku-gaming-workspace toggle")

-- Until the end of this file, an app launched at login also starts its guard,
-- including the Omakade line that --gaming-omakade-autostart inserts below.
local launch_on_start = o.launch_on_start
o.launch_on_start = function(command)
  launch_on_start(command)
  for role, launch in pairs(LAUNCHES) do
    if launch == command then
      hl.on("hyprland.start", function() mark_launched(role) end)
    end
  end
end

o.exec_on_start("haoshoku-default-browser")
-- Hyprland does not process XDG autostart, so
-- /etc/xdg/autostart/org.kde.kdeconnect.daemon.desktop never fires. Start explicitly
-- instead of relying on incidental D-Bus activation for phone sync after login.
o.exec_on_start("/usr/bin/kdeconnectd")
-- Steam lives in special:steam (SUPER + S) and autostarts silently there at login; Omakade opens on gaming slot 2 (SUPER + SHIFT + G).
o.exec_on_start("[workspace special:steam silent] uwsm-app -- steam")
o.launch_on_start(T3_LAUNCH)
o.launch_on_start(LAUNCHES.vesktop)
o.launch_on_start(LAUNCHES.teams)
o.launch_on_start(LAUNCHES.notion)
o.launch_on_start(LAUNCHES.ghostty)
o.launch_on_start = launch_on_start

return M
