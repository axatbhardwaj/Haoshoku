import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Runs the shipped Omarchy workspace module against a scripted Hyprland and
 * Omarchy 4.6 API, so tests observe behavior (dispatches, rules, launches)
 * rather than source text. `require("hypr.haoshoku.<name>")` resolves to the
 * repository overlay directory, as Hyprland resolves it to ~/.config/hypr.
 */

const root = path.resolve(import.meta.dir, "..");
export const overlayDirectory = path.join(root, "configs/omarchy/haoshoku");
export const workspacesModule =
	process.env.HAOSHOKU_RUNTIME_OVERLAY ??
	path.join(overlayDirectory, "workspaces.lua");
export const lua = Bun.which("lua5.4") ?? Bun.which("lua");

const prelude = `
local overlay_directory, module_path = ...
package.path = overlay_directory .. "/?.lua;" .. package.path
package.preload["default.hypr.keyboard"] = function()
  return { key = function(name) return name end }
end
local real_require = require
function require(name)
  local local_name = name:match("^hypr%.haoshoku%.(.+)$")
  if local_name then return real_require(local_name) end
  return real_require(name)
end

clock = 1000
os.time = function() return math.floor(clock) end

monitors, windows, active_monitor, active_workspace, visible_special = {}, {}, nil, nil, {}
active_window = nil
resize_on_border = true
local events, timers, handles, binds = {}, {}, {}, {}
obs = {
  moves = {}, toggles = {}, focus = {}, exec = {}, window_rules = {},
  start = {}, unbinds = {}, layouts = {}, other = {}, configs = {}, stock = {},
}

local function action(kind, value) return { kind = kind, value = value } end

local function find_monitor(name)
  for _, monitor in ipairs(monitors) do
    if monitor.name == name then return monitor end
  end
end

hl = {
  get_monitors = function() return monitors end,
  get_windows = function() return windows end,
  get_active_monitor = function() return find_monitor(active_monitor) end,
  get_active_workspace = function() return active_workspace end,
  get_active_window = function() return active_window end,
  get_workspace = function(name)
    local shown = visible_special[name]
    if shown then return { name = name, visible = true, monitor = find_monitor(shown) } end
    return nil
  end,
  on = function(name, fn) events[name] = events[name] or {}; table.insert(events[name], fn) end,
  timer = function(fn, options) table.insert(timers, { fn = fn, options = options, due = clock + options.timeout / 1000 }) end,
  exec_cmd = function(command) table.insert(obs.exec, command) end,
  -- Hyprland 0.57 merges a registration into the enabled rule with the same
  -- selector string and returns that shared handle (WorkspaceRuleManager).
  workspace_rule = function(rule)
    for _, handle in ipairs(handles) do
      if handle.enabled and handle.rule.workspace == rule.workspace then
        for key, value in pairs(rule) do handle.rule[key] = value end
        return handle
      end
    end
    local copy = {}
    for key, value in pairs(rule) do copy[key] = value end
    local handle = { rule = copy, enabled = true }
    function handle:set_enabled(value) self.enabled = value end
    function handle:is_enabled() return self.enabled end
    table.insert(handles, handle)
    return handle
  end,
  window_rule = function(rule) table.insert(obs.window_rules, rule) end,
  bind = function(keys, dispatcher) binds[keys] = dispatcher end,
  unbind = function(keys) binds[keys] = nil; table.insert(obs.unbinds, keys) end,
  config = function(options)
    table.insert(obs.configs, options)
    local general = options.general or {}
    if general.resize_on_border ~= nil then resize_on_border = general.resize_on_border end
  end,
  get_config = function(name)
    if name == "general.resize_on_border" then return resize_on_border end
    return { top = 0, right = 0, bottom = 0, left = 0 }
  end,
  layout = { register = function(name, provider) obs.layouts[name] = provider end },
  dispatch = function(dispatched)
    if type(dispatched) == "function" then return dispatched() end
    if dispatched.kind == "move" then table.insert(obs.moves, dispatched.value)
    elseif dispatched.kind == "toggle_special" then table.insert(obs.toggles, dispatched.value)
    elseif dispatched.kind == "focus" then table.insert(obs.focus, dispatched.value)
    else table.insert(obs.other, dispatched) end
  end,
  dsp = {
    window = {
      move = function(options) return action("move", options) end,
      swap = function(options) return action("swap", options) end,
      float = function(options) return action("float", options) end,
      fullscreen = function(options) return action("fullscreen", options) end,
      close = function() return action("close") end,
    },
    workspace = { toggle_special = function(name) return action("toggle_special", name) end },
    focus = function(options) return action("focus", options) end,
    group = { toggle = function() return action("group_toggle") end },
    layout = function(name) return action("layout", name) end,
    exec_cmd = function(command) return action("exec", command) end,
  },
}

local function block_id(monitor, slot)
  return monitor.block * 10 + slot
end

-- Omarchy's own number key action: it only switches workspace.
-- Like Omarchy, it keeps an expression for every action it hands out.
local function stock_focus(slot)
  local function focus()
    table.insert(obs.stock, slot)
    local monitor = find_monitor(active_monitor)
    if monitor then
      active_workspace = { id = block_id(monitor, slot) }
      emit("workspace.active", active_workspace)
    end
  end
  o.bind_expressions[focus] = "o.workspaces.focus(" .. slot .. ")"
  return focus
end

o = {
  workspaces = { workspace_id = block_id, focus = stock_focus },
  bind_expressions = {},
  has_tag = function(window, name)
    for _, tag in ipairs(window.tags or {}) do
      if tag == name then return true end
    end
    return false
  end,
  launch = function(command) return "uwsm-app -- " .. command end,
  launch_sole = function(match, command) return "omarchy-launch-or-focus " .. match .. " " .. command end,
  bind = function(keys, description, dispatcher)
    if type(dispatcher) == "string" then dispatcher = action("exec", dispatcher) end
    hl.bind(keys, dispatcher)
  end,
  rebind = function(keys, description, dispatcher)
    hl.unbind(keys)
    o.bind(keys, description, dispatcher)
  end,
  window = function(match, rules) rules.match = match; hl.window_rule(rules) end,
  exec_on_start = function(command) table.insert(obs.start, command) end,
}
o.launch_on_start = function(command) o.exec_on_start(o.launch(command)) end
-- tiling.lua binds the number keys before any overlay loads.
for slot = 1, 10 do
  o.bind("SUPER + code:" .. (slot + 9), "Switch to workspace " .. slot, stock_focus(slot))
end

function emit(name, ...)
  for _, fn in ipairs(events[name] or {}) do fn(...) end
end

function fire_timers()
  local pending = timers
  timers = {}
  for _, timer in ipairs(pending) do timer.fn() end
end

-- Let time pass, firing only the timers that come due.
function advance(seconds)
  clock = clock + seconds
  local pending = timers
  timers = {}
  for _, timer in ipairs(pending) do
    if timer.due <= clock then timer.fn() else table.insert(timers, timer) end
  end
end

function pending_timers() return #timers end

function open(class, address, workspace)
  local window = { class = class, address = address or "0x" .. class, workspace = workspace }
  table.insert(windows, window)
  emit("window.open", window)
  return window
end

function press(keys)
  local dispatcher = binds[keys]
  assert(dispatcher, "no binding for " .. keys)
  if type(dispatcher) == "function" then dispatcher()
  elseif dispatcher.kind == "exec" then table.insert(obs.exec, dispatcher.value)
  else hl.dispatch(dispatcher) end
end

function bound(keys) return binds[keys] ~= nil end

-- What the keybindings menu does with a function bind: evaluate the expression
-- registered for it and dispatch the result.
function replay(keys)
  local expression = o.bind_expressions[binds[keys]]
  assert(expression, "no menu expression for " .. keys)
  hl.dispatch(assert(load("return " .. expression))())
end

function active_rules()
  local rules = {}
  for _, handle in ipairs(handles) do
    if handle.enabled then rules[handle.rule.workspace] = handle.rule end
  end
  return rules
end

function reset()
  obs.moves, obs.toggles, obs.focus, obs.exec, obs.stock = {}, {}, {}, {}, {}
end

local function quote(text)
  return '"' .. (text:gsub('[%c"\\\\]', function(character)
    return string.format("\\\\u%04x", character:byte())
  end)) .. '"'
end

local function encode(value)
  local kind = type(value)
  if kind == "table" then
    if next(value) == nil then return "{}" end
    if #value > 0 then
      local items = {}
      for _, item in ipairs(value) do items[#items + 1] = encode(item) end
      return "[" .. table.concat(items, ",") .. "]"
    end
    local keys = {}
    for key in pairs(value) do keys[#keys + 1] = tostring(key) end
    table.sort(keys)
    local items = {}
    for _, key in ipairs(keys) do
      local item = value[key]
      if item == nil then item = value[tonumber(key)] end
      if type(item) ~= "function" then
        items[#items + 1] = quote(key) .. ":" .. encode(item)
      end
    end
    return "{" .. table.concat(items, ",") .. "}"
  elseif kind == "string" then
    return quote(value)
  elseif kind == "number" or kind == "boolean" then
    return tostring(value)
  end
  return "null"
end

function report(value) print("RESULT " .. encode(value)) end

function load_workspaces() return dofile(module_path) end
`;

/**
 * Executes `scenario` (Lua) after the prelude and returns every `report(...)`
 * value in order, plus the raw process result for diagnostics.
 */
export function runWorkspacesLua(scenario, { env = {} } = {}) {
	const runtime = fs.mkdtempSync(path.join(os.tmpdir(), "haoshoku-ws-lua-"));
	try {
		const result = Bun.spawnSync(
			[lua, "-", overlayDirectory, workspacesModule],
			{
				stdin: Buffer.from(`${prelude}\n${scenario}\n`),
				env: {
					PATH: process.env.PATH,
					HOME: runtime,
					XDG_CONFIG_HOME: path.join(runtime, ".config"),
					XDG_STATE_HOME: path.join(runtime, ".local/state"),
					XDG_RUNTIME_DIR: runtime,
					...env,
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const stdout = result.stdout.toString();
		const reports = stdout
			.split("\n")
			.filter((line) => line.startsWith("RESULT "))
			.map((line) => JSON.parse(line.slice("RESULT ".length)));
		return {
			exitCode: result.exitCode,
			stderr: result.stderr.toString(),
			reports,
			runtime,
		};
	} finally {
		fs.rmSync(runtime, { recursive: true, force: true });
	}
}
