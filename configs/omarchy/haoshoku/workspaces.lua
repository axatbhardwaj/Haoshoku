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

local handles = {}
local portrait = {}

-- Rebuild every workspace rule for the monitors connected now. App slots stay
-- persistent on their owner; every slot of a monitor at an odd (quarter-turn)
-- transform gets the portrait rows, without making its empty slots persistent.
-- Superseded rules are disabled, which also clears portrait rows from a
-- monitor that turned back to landscape or went away.
function M.apply(gone)
  for _, handle in ipairs(handles) do
    if handle and handle.set_enabled then
      handle:set_enabled(false)
    end
  end
  handles, portrait = {}, {}
  if not enabled() then
    return
  end

  local monitors = M.monitors(gone)
  local rules = {}
  for _, assignment in ipairs(M.assignments(monitors)) do
    for _, slot in pairs(assignment.slots) do
      local id = tostring(o.workspaces.workspace_id(assignment.monitor, slot))
      rules[id] = { workspace = id, monitor = assignment.monitor.name, persistent = true }
    end
  end
  for _, monitor in ipairs(monitors) do
    if (monitor.transform or 0) % 2 == 1 then
      for slot = 1, 10 do
        local id = tostring(o.workspaces.workspace_id(monitor, slot))
        rules[id] = rules[id] or { workspace = id }
        rules[id].layout = "lua:" .. PORTRAIT_LAYOUT
        portrait[id] = true
      end
    end
  end
  for _, rule in pairs(rules) do
    handles[#handles + 1] = hl.workspace_rule(rule)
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

return M
