-- The API of editor scripts, as far as the Lua engine does not have it. What needs the project or VS Code is asked from there with `host`.
local native = ...
local M = {}

--- Things that scripts only pass on are userdata, as in the Defold editor: its own Lua code tells them from tables that way.
local function object(fields, kind)
    kind.__index = kind.__index or function(o, k) return native.unwrap(o)[k] end
    kind.__newindex = kind.__newindex or function(o, k, v) native.unwrap(o)[k] = v end
    return native.wrap(fields, kind)
end
local function kind_of(v) return type(v) == "userdata" and getmetatable(v) or nil end

---- JSON ----------------------------------------------------------------------

json = {}
local null = setmetatable({}, { __tostring = function() return "null" end })
local escapes = { ['"'] = '\\"', ['\\'] = '\\\\', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t', ['\b'] = '\\b', ['\f'] = '\\f' }
local function quote(s)
    return '"' .. s:gsub('[%c"\\]', function(c) return escapes[c] or string.format('\\u%04x', c:byte()) end) .. '"'
end
local function is_message(v)
    local mt = kind_of(v)
    return mt and mt.message
end
local function encode(v, out, seen)
    local t = type(v)
    if v == nil or v == null then out[#out + 1] = "null"
    elseif t == "boolean" then out[#out + 1] = tostring(v)
    elseif t == "number" then
        if v ~= v or v == math.huge or v == -math.huge then error("a number that JSON does not have: " .. tostring(v), 0) end
        out[#out + 1] = (v == math.floor(v) and math.abs(v) < 2 ^ 53) and string.format("%d", v) or string.format("%.17g", v)
    elseif t == "string" then out[#out + 1] = quote(v)
    elseif is_message(v) then out[#out + 1] = quote(tostring(v))
    elseif t == "table" then
        if seen[v] then error("a table inside itself cannot become JSON", 0) end
        seen[v] = true
        local n = #v
        local keys = {}
        for k in pairs(v) do if not (type(k) == "number" and k >= 1 and k <= n and k == math.floor(k)) then keys[#keys + 1] = k end end
        if n > 0 and #keys == 0 or next(v) == nil and not v.__object then
            out[#out + 1] = "["
            for i = 1, n do
                if i > 1 then out[#out + 1] = "," end
                encode(v[i], out, seen)
            end
            out[#out + 1] = "]"
        else
            for i = 1, n do keys[#keys + 1] = i end
            table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
            out[#out + 1] = "{"
            for i, k in ipairs(keys) do
                if type(k) ~= "string" and type(k) ~= "number" then error("a key of type " .. type(k) .. " cannot become JSON", 0) end
                if i > 1 then out[#out + 1] = "," end
                out[#out + 1] = quote(tostring(k)) .. ":"
                encode(v[k], out, seen)
            end
            out[#out + 1] = "}"
        end
        seen[v] = nil
    else error("a " .. t .. " cannot become JSON", 0) end
end
function json.encode(v)
    local out = {}
    encode(v, out, {})
    return table.concat(out)
end

local function utf8(n)
    if n < 0x80 then return string.char(n) end
    if n < 0x800 then return string.char(0xC0 + math.floor(n / 64), 0x80 + n % 64) end
    if n < 0x10000 then return string.char(0xE0 + math.floor(n / 4096), 0x80 + math.floor(n / 64) % 64, 0x80 + n % 64) end
    return string.char(0xF0 + math.floor(n / 262144), 0x80 + math.floor(n / 4096) % 64, 0x80 + math.floor(n / 64) % 64, 0x80 + n % 64)
end
local plain = { b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" }
local function decode_at(s, at)
    at = s:find("%S", at)
    local c = at and s:sub(at, at)
    local function bad() error("JSON cannot be read at character " .. tostring(at or #s + 1), 0) end
    if c == "{" then
        local out = {}
        at = s:find("%S", at + 1)
        if at and s:sub(at, at) == "}" then return out, at + 1 end
        while true do
            local key
            at = s:find("%S", at)
            if not at or s:sub(at, at) ~= '"' then bad() end
            key, at = decode_at(s, at)
            at = s:find("%S", at)
            if not at or s:sub(at, at) ~= ":" then bad() end
            out[key], at = decode_at(s, at + 1)
            at = s:find("%S", at)
            local d = at and s:sub(at, at)
            if d == "}" then return out, at + 1 elseif d ~= "," then bad() end
            at = at + 1
        end
    elseif c == "[" then
        local out, n = {}, 0
        at = s:find("%S", at + 1)
        if at and s:sub(at, at) == "]" then return out, at + 1 end
        while true do
            n = n + 1
            out[n], at = decode_at(s, at)
            at = s:find("%S", at)
            local d = at and s:sub(at, at)
            if d == "]" then return out, at + 1 elseif d ~= "," then bad() end
            at = at + 1
        end
    elseif c == '"' then
        local parts, from = {}, at + 1
        while true do
            local stop = s:find('["\\]', from)
            if not stop then bad() end
            parts[#parts + 1] = s:sub(from, stop - 1)
            if s:sub(stop, stop) == '"' then return table.concat(parts), stop + 1 end
            local e = s:sub(stop + 1, stop + 1)
            if e == "u" then
                local n = tonumber(s:sub(stop + 2, stop + 5), 16)
                if not n then bad() end
                from = stop + 6
                if n >= 0xD800 and n < 0xDC00 then
                    local low = tonumber(s:match("^\\u(%x%x%x%x)", from) or "", 16)
                    if low then n, from = 0x10000 + (n - 0xD800) * 1024 + (low - 0xDC00), from + 6 end
                end
                parts[#parts + 1] = utf8(n)
            else
                parts[#parts + 1] = plain[e] or e
                from = stop + 2
            end
        end
    end
    for word, value in pairs({ ["true"] = true, ["false"] = false }) do if s:sub(at or 1, (at or 1) + #word - 1) == word then return value, at + #word end end
    if at and s:sub(at, at + 3) == "null" then return nil, at + 4 end
    local digits = at and s:match("^-?%d+%.?%d*[eE]?[-+]?%d*", at)
    if not digits or not tonumber(digits) then bad() end
    return tonumber(digits), at + #digits
end
function json.decode(s, options)
    local value, at = decode_at(s, 1)
    if options and options.all then
        local out = { value }
        while s:find("%S", at) do
            value, at = decode_at(s, at)
            out[#out + 1] = value
        end
        return out
    end
    if s:find("%S", at) then error("JSON goes on after its end at character " .. at, 0) end
    return value
end

--- Asks VS Code. The answer is `{value = ...}` or `{error = ...}`.
local function host(name, ...)
    local args, n = { ... }, select("#", ...)
    for i = 1, n do if args[i] == nil then args[i] = null end end
    local answer = json.decode(native.host(json.encode({ __object = true, name = name, args = args })))
    if answer.error then error(answer.error, 3) end
    return answer.value
end

---- Texts in the language of the editor -----------------------------------------

localization = {}
local texts
local function text_of(v)
    return is_message(v) and tostring(v) or v
end
local message_type = { message = true, __tostring = function(m) return m.make() end, __concat = function(a, b) return tostring(a) .. tostring(b) end }
local function message(make) return object({ make = make }, message_type) end
function localization.message(key, vars)
    return message(function()
        texts = texts or host("texts")
        return ((texts[key] or key):gsub("{%s*([%w_-]+)[^{}]*}", function(name) return vars and vars[name] ~= nil and tostring(vars[name]) or nil end))
    end)
end
local function join(items, last)
    return message(function()
        local out = {}
        for i, v in ipairs(items) do out[i] = tostring(v) end
        if #out < 2 then return out[1] or "" end
        local tail = table.remove(out)
        return table.concat(out, ", ") .. last .. tail
    end)
end
function localization.and_list(items) return join(items, " and ") end
function localization.or_list(items) return join(items, " or ") end
function localization.concat(items, separator)
    return message(function()
        local out = {}
        for i, v in ipairs(items) do out[i] = tostring(v) end
        return table.concat(out, separator or "")
    end)
end

---- The project -----------------------------------------------------------------

local info = json.decode(native.info)
editor = { platform = info.platform, version = info.version, engine_sha1 = info.sha1, editor_sha1 = info.sha1, tx = {}, ui = {}, prefs = {}, bundle = {} }

-- One table for each node, so that they can be compared.
local nodes = setmetatable({}, { __mode = "v" })
local node_type = { node = true, __tostring = function(n) return "node: " .. n.id end }
local function node_of(id)
    if nodes[id] then return nodes[id] end
    local n = object({ id = id }, node_type)
    nodes[id] = n
    return n
end
local tiles_type
--- Values on their way to Lua and back.
local function received(v)
    if type(v) ~= "table" then return v end
    if v["$node"] then return node_of(v["$node"]) end
    if v["$tiles"] then
        local tiles = tilemap.tiles.new()
        local c = v["$tiles"]
        for i = 1, #c, 4 do tiles.cells[c[i] .. "," .. c[i + 1]] = { c[i], c[i + 1], c[i + 2], c[i + 3] } end
        return tiles
    end
    for k, x in pairs(v) do v[k] = received(x) end
    return v
end
local function sent(v)
    local mt = kind_of(v)
    if mt == node_type then return { ["$node"] = v.id } end
    if mt == tiles_type then
        local out = {}
        for _, c in pairs(v.cells) do for i = 1, 4 do out[#out + 1] = c[i] end end
        return { ["$tiles"] = out }
    end
    if type(v) ~= "table" or is_message(v) then return v end
    local out = {}
    for k, x in pairs(v) do out[k] = sent(x) end
    return out
end
local function check_node(n)
    if type(n) == "string" then
        if n:sub(1, 1) ~= "/" then error("A resource path starts with /: " .. n, 3) end
    elseif kind_of(n) ~= node_type then error("Neither a resource path nor a node: " .. tostring(n), 3) end
    return sent(n)
end
function editor.get(n, name) return received(host("get", check_node(n), name)) end
function editor.properties(n) return host("properties", check_node(n)) end
for _, what in ipairs({ "get", "set", "add", "reset", "reorder" }) do
    editor["can_" .. what] = function(n, name) return host("can", what, check_node(n), name) end
end
local step_type = {}
local function step(op, n, name, rest)
    rest.op, rest.node, rest.name = op, check_node(n), name
    return object(rest, step_type)
end
function editor.tx.set(n, name, value) return step("set", n, name, { value = sent(value) }) end
function editor.tx.add(n, name, value) return step("add", n, name, { value = sent(value) }) end
function editor.tx.clear(n, name) return step("clear", n, name, {}) end
function editor.tx.reset(n, name) return step("reset", n, name, {}) end
function editor.tx.remove(n, name, child) return step("remove", n, name, { child = check_node(child) }) end
function editor.tx.reorder(n, name, children)
    local list = {}
    for i, c in ipairs(children) do list[i] = check_node(c) end
    return step("reorder", n, name, { children = list })
end
function editor.transact(steps)
    local list = {}
    for i, s in ipairs(steps) do
        if kind_of(s) ~= step_type then error("Step " .. i .. " was not made with editor.tx", 2) end
        list[i] = native.unwrap(s)
    end
    host("transact", list)
end
function editor.save() host("save") end
function editor.resource_attributes(path) return host("resource_attributes", path) end
function editor.resource_children(path) return host("resource_children", path) end
function editor.create_directory(path) host("create_directory", path) end
function editor.delete_directory(path) host("delete_directory", path) end
function editor.create_resources(list) host("create_resources", list) end
function editor.external_file_attributes(path) return host("external_file_attributes", path) end
function editor.open_external_file(path) host("open_external_file", path) end
function editor.browse(url) host("browse", url) end
function editor.fetch_libraries() host("fetch_libraries") end
function editor.execute(...)
    local command = { ... }
    local options = {}
    if type(command[#command]) == "table" then options = table.remove(command) end
    for i, part in ipairs(command) do command[i] = tostring(part) end
    return host("execute", command, options)
end
function editor.bob(options, ...)
    if type(options) ~= "table" then return editor.bob({}, options, ...) end
    local args = {}
    for k, v in pairs(options) do
        local name = "--" .. k:gsub("_", "-")
        for _, one in ipairs(type(v) == "table" and v or { v }) do
            if one then args[#args + 1] = name end
            if one and one ~= true then args[#args + 1] = tostring(one) end
        end
    end
    for _, c in ipairs({ ... }) do args[#args + 1] = c end
    host("bob", args)
end
function editor.command(options) return options end

---- Settings of scripts -----------------------------------------------------------

editor.prefs.SCOPE = { GLOBAL = "global", PROJECT = "project" }
editor.prefs.schema = {}
local first = { array = {}, boolean = false, integer = 0, keyword = "", number = 0, object_of = {}, password = "", set = {}, string = "", tuple = {} }
for _, kind in ipairs({ "array", "boolean", "enum", "integer", "keyword", "number", "object", "object_of", "one_of", "password", "set", "string", "tuple" }) do
    editor.prefs.schema[kind] = function(options)
        local s = { kind = kind }
        for k, v in pairs(options or {}) do s[k] = v end
        return s
    end
end
local schemas = {}
local function default_of(s)
    if s.default ~= nil then return s.default end
    if s.kind == "enum" then return s.values[1] end
    if s.kind == "one_of" then return default_of(s.schemas[1]) end
    if s.kind == "object" then return nil end
    return first[s.kind]
end
local function fits(s, v)
    local k, t = s.kind, type(v)
    if k == "boolean" then return t == "boolean" end
    if k == "string" or k == "keyword" or k == "password" then return t == "string" end
    if k == "number" then return t == "number" end
    if k == "integer" then return t == "number" and v == math.floor(v) end
    if k == "enum" then
        for i = 1, #s.values do if s.values[i] == v then return true end end
        return false
    end
    if k == "one_of" then
        for _, o in ipairs(s.schemas) do if fits(o, v) then return true end end
        return false
    end
    if t ~= "table" then return false end
    if k == "array" then for _, x in ipairs(v) do if not fits(s.item, x) then return false end end end
    if k == "tuple" then for i, x in ipairs(s.items) do if not fits(x, v[i]) then return false end end end
    if k == "set" then for x in pairs(v) do if not fits(s.item, x) then return false end end end
    if k == "object_of" then for a, b in pairs(v) do if not fits(s.key, a) or not fits(s.val, b) then return false end end end
    if k == "object" then for p, o in pairs(s.properties) do if v[p] ~= nil and not fits(o, v[p]) then return false end end end
    return true
end
--- The schema for a key, and the scope that it takes from what is around it.
local function schema_at(key)
    local best, name
    for k, s in pairs(schemas) do if (k == key or key:sub(1, #k + 1) == k .. ".") and (not name or #k > #name) then best, name = s, k end end
    if not best then return nil end
    local scope = best.scope
    for part in key:sub(#name + 2):gmatch("[^.]+") do
        best = best.properties and best.properties[part]
        if not best then return nil end
        scope = best.scope or scope
    end
    return best, scope or "global"
end
local function known(key)
    local s, scope = schema_at(key)
    if s then return s, scope end
    -- Part of the way to some that are known.
    for k in pairs(schemas) do if k:sub(1, #key + 1) == key .. "." then return { kind = "object", properties = {}, partial = true }, "global" end end
    error('No schema for the preference "' .. tostring(key) .. '"', 3)
end
local function children_of(s, key)
    local out = {}
    for p, o in pairs(s.properties or {}) do out[p] = o end
    if s.partial then for k, o in pairs(schemas) do if k:sub(1, #key + 1) == key .. "." then out[k:sub(#key + 2)] = o end end end
    return out
end
local function pref_get(key, s, scope)
    if s.kind == "object" then
        local out = {}
        for p, o in pairs(children_of(s, key)) do
            local v = pref_get(key .. "." .. p, o, o.scope or scope)
            if v == nil and s.default then v = s.default[p] end
            out[p] = v
        end
        return out
    end
    local stored = host("pref_get", key, scope, s.kind == "password")
    -- Keys of tables are texts in JSON; sets and tables by other keys are stored as pairs.
    if type(stored) == "table" and stored.pairs then
        local out = {}
        for _, p in ipairs(stored.pairs) do out[p[1]] = p[2] end
        stored = out
    end
    if stored ~= nil and fits(s, stored) then return stored end
    return default_of(s)
end
function editor.prefs.get(key)
    local s, scope = known(key)
    return pref_get(key, s, scope)
end
local function pref_set(key, s, scope, v)
    if s.kind == "object" then
        for p, o in pairs(children_of(s, key)) do if v[p] ~= nil then pref_set(key .. "." .. p, o, o.scope or scope, v[p]) end end
        return
    end
    if s.kind == "set" or s.kind == "object_of" then
        local list = {}
        for a, b in pairs(v) do list[#list + 1] = { a, b } end
        v = { pairs = list }
    end
    host("pref_set", key, scope, s.kind == "password", v)
end
function editor.prefs.set(key, v)
    local s, scope = known(key)
    if not fits(s, v) then error('The preference "' .. key .. '" cannot be ' .. tostring(v), 2) end
    pref_set(key, s, scope, v)
end
function editor.prefs.is_set(key)
    local s, scope = schema_at(key)
    if not s then return false end
    local function any(k, o, sc)
        if o.kind ~= "object" then return host("pref_get", k, sc, o.kind == "password") ~= nil end
        for p, x in pairs(children_of(o, k)) do if any(k .. "." .. p, x, x.scope or sc) then return true end end
        return false
    end
    return any(key, s, scope)
end

---- Dialogs ---------------------------------------------------------------------

local ui = editor.ui
local function names(list, ...)
    local out = {}
    for _, n in ipairs({ ... }) do out[n:upper():gsub("-", "_")] = n end
    ui[list] = out
end
names("ALIGNMENT", "top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right")
names("COLOR", "text", "hint", "override", "warning", "error")
names("HEADING_STYLE", "h1", "h2", "h3", "h4", "h5", "h6", "dialog", "form")
names("ICON", "open-resource", "plus", "minus", "clear")
names("ISSUE_SEVERITY", "warning", "error")
names("ORIENTATION", "vertical", "horizontal")
names("PADDING", "none", "small", "medium", "large")
names("SPACING", "none", "small", "medium", "large")
names("TEXT_ALIGNMENT", "left", "center", "right", "justify")

local component_type = {}
for _, kind in ipairs({ "button", "check_box", "dialog", "dialog_button", "grid", "heading", "horizontal", "icon", "image", "integer_field", "label", "number_field", "paragraph", "scroll", "select_box", "separator", "string_field", "tab", "tabs", "vertical" }) do
    ui[kind] = function(props) return object({ kind = kind, props = props or {} }, component_type) end
end
function ui.component(fn)
    return function(props) return object({ fn = fn, props = props or {} }, component_type) end
end

-- The component that is being drawn right now. Its state belongs to its place in the dialog.
local current
local function hook(what)
    if not current then error(what .. " can only be used in the function of a component", 3) end
    current.at = current.at + 1
    return current.hooks, current.at, current.view
end
function ui.use_state(init, ...)
    local hooks, at, view = hook("use_state")
    if not hooks[at] then
        local value = init
        if type(init) == "function" then value = init(...) end
        local h = { value = value }
        h.set = function(v, ...)
            if type(v) == "function" then v = v(h.value, ...) end
            if h.value ~= v then h.value, view.changed = v, true end
        end
        hooks[at] = h
    end
    return hooks[at].value, hooks[at].set
end
function ui.use_memo(compute, ...)
    local hooks, at = hook("use_memo")
    local args, n = { ... }, select("#", ...)
    local h = hooks[at]
    local same = h and h.n == n and h.compute == compute
    for i = 1, n do same = same and h.args[i] == args[i] end
    if not same then
        h = { compute = compute, args = args, n = n, out = { compute(...) } }
        hooks[at] = h
    end
    return (table.unpack or unpack)(h.out, 1, table.maxn and table.maxn(h.out) or #h.out)
end

local draw
--- Items of a list may be left out with false or nil, also in the middle of it.
local function each(list, take)
    local last = 0
    for k in pairs(list or {}) do if type(k) == "number" and k > last then last = k end end
    for i = 1, last do take(list[i], i) end
end
--- Handlers are named after their place: a click that was made before the last change was drawn still finds the right one.
local function on(view, key, fn)
    if not fn then return nil end
    view.handlers[key] = fn
    return key
end
local function issue_of(v)
    return v and { severity = v.severity, message = text_of(v.message) } or nil
end
function draw(view, c, place)
    if not c then return nil end
    if kind_of(c) ~= component_type then error("Not a component: " .. tostring(c), 0) end
    if c.fn then
        local known_here = view.states[place]
        if not known_here or known_here.fn ~= c.fn then known_here = { fn = c.fn, hooks = {} } end
        view.states[place], view.used[place] = known_here, true
        local before = current
        current = { hooks = known_here.hooks, at = 0, view = view }
        local ok, out = pcall(c.fn, c.props)
        current = before
        if not ok then error(out, 0) end
        return draw(view, out, place .. "/f")
    end
    local p, out = c.props, { kind = c.kind }
    for _, k in ipairs({ "text_alignment", "color", "word_wrap", "style", "alignment", "grow", "row_span", "column_span", "padding", "spacing", "enabled", "indeterminate", "icon", "orientation", "width", "height", "image", "default", "cancel" }) do
        if type(p[k]) ~= "table" and type(p[k]) ~= "userdata" then out[k] = p[k] end
    end
    out.text, out.title, out.tooltip, out.issue = text_of(p.text), text_of(p.title), text_of(p.tooltip), issue_of(p.issue)
    local function list(from, name)
        local made = {}
        each(from, function(x, i) made[#made + 1] = draw(view, x, place .. "/" .. name .. i) end)
        return made
    end
    if c.kind == "grid" then
        out.rows, out.constraints = {}, { rows = {}, columns = {} }
        each(p.children, function(row, i)
            local cells = {}
            -- A cell that is left out still takes its place.
            each(row or nil, function(x, n) cells[n] = draw(view, x, place .. "/" .. i .. "." .. n) or false end)
            if row then out.rows[#out.rows + 1] = cells end
        end)
        for _, k in ipairs({ "rows", "columns" }) do each(p[k], function(x, i) out.constraints[k][i] = x and x.grow and true or false end) end
    elseif c.kind == "scroll" then out.children = { draw(view, p.content, place .. "/c") }
    elseif c.kind == "tabs" then out.children = list(p.tabs, "t")
    elseif c.kind == "tab" then out.children = { draw(view, p.content, place .. "/c") }
    elseif c.kind == "dialog" then
        out.header = draw(view, p.header or ui.heading({ text = p.title, style = "dialog" }), place .. "/h")
        out.content = draw(view, p.content, place .. "/c")
        out.buttons = list(p.buttons or { ui.dialog_button({ text = localization.message("dialog.button.close"), cancel = true, default = true }) }, "b")
    elseif p.children then out.children = list(p.children, "c") end
    if c.kind == "dialog_button" then out.press = on(view, place, function() view.done, view.result = true, p.result end)
    elseif c.kind == "button" then out.press = on(view, place, p.on_pressed) end
    if c.kind == "select_box" then
        out.options, out.selected = {}, 0
        for i, o in ipairs(p.options or {}) do
            out.options[i] = tostring((p.to_string or tostring)(o))
            if o == p.value then out.selected = i end
        end
        if out.selected == 0 and p.value ~= nil then out.other = tostring((p.to_string or tostring)(p.value)) end
        out.change = on(view, place, p.on_value_changed and function(i) p.on_value_changed(p.options[i]) end)
    elseif p.value ~= nil or p.on_value_changed then
        out.value = p.value
        if c.kind == "string_field" then out.value = p.value ~= nil and tostring(text_of(p.value)) or "" end
        out.change = on(view, place, p.on_value_changed)
    end
    return out
end

function ui.show_dialog(dialog)
    local view = { states = {} }
    local id = host("dialog_open")
    local ok, result = pcall(function()
        while true do
            view.handlers, view.used, view.changed = {}, {}, false
            local tree = draw(view, dialog, "")
            if not tree or tree.kind ~= "dialog" then error("The component is not a dialog", 0) end
            for place in pairs(view.states) do if not view.used[place] then view.states[place] = nil end end
            -- It goes on here once something happens in it.
            local event = host("dialog_show", id, tree)
            if event.closed then
                for _, b in ipairs(tree.buttons) do if b.cancel then view.handlers[b.press]() end end
                return view.result
            end
            local handler = view.handlers[event.handler]
            if handler then
                if event.value == nil then handler() else handler(event.value) end
            end
            if view.done then return view.result end
        end
    end)
    host("dialog_close", id)
    if not ok then error(result, 0) end
    return result
end
local function dialog_options(o)
    local out = { __object = true }
    for k, v in pairs(o or {}) do out[k] = text_of(v) end
    return out
end
function ui.show_external_file_dialog(o) return host("choose_file", dialog_options(o), false) end
function ui.show_external_directory_dialog(o) return host("choose_file", dialog_options(o), true) end
function ui.show_resource_dialog(o) return host("choose_resource", dialog_options(o)) end
function ui.open_resource(path, view, args) host("open_resource", path, view, args) end

---- The network, archives and images ----------------------------------------------

http = { server = {} }
function http.request(url, options)
    options = options or {}
    local answer = host("http", url, { __object = true, method = options.method, headers = options.headers, body = options.body and native.base64(options.body), path = options.path })
    if answer.body then
        local body = native.unbase64(answer.body)
        if options.as == "json" then answer.body = json.decode(body) elseif options.as == "string" then answer.body = body else answer.body = nil end
    end
    return answer
end
-- Scripts may describe their own pages; there is no server here that shows them.
for _, name in ipairs({ "route", "response", "json_response", "resource_response", "external_file_response" }) do http.server[name] = function() return { __object = true } end end

zlib = { deflate = function(s) return native.deflate(s) end, inflate = function(s) return native.inflate(s) end }

zip = { METHOD = { DEFLATED = "deflated", STORED = "stored" }, ON_CONFLICT = { ERROR = "error", OVERWRITE = "overwrite", SKIP = "skip" } }
function zip.pack(output, options, entries)
    if not entries then options, entries = {}, options end
    local list = {}
    for i, e in ipairs(entries) do
        if type(e) == "string" then e = { e } end
        list[i] = { from = e[1], to = e[2] or e[1], stored = (e.method or options.method) == "stored", level = e.level or options.level or 6 }
        if not e[2] and (e[1]:sub(1, 1) == "/" or e[1]:find("..", 1, true)) then error("A target path is needed for " .. e[1], 2) end
    end
    native.zip_pack(output, list)
end
function zip.unpack(archive, ...)
    local target, options, paths
    for _, a in ipairs({ ... }) do
        if type(a) == "string" then target = a elseif a.on_conflict or next(a) == nil then options = a else paths = a end
    end
    native.zip_unpack(archive, target or archive:match("^(.*)[/\\][^/\\]*$") or ".", options and options.on_conflict or "error", paths)
end

image = {
    load_file = function(path) return native.image_load(path) end,
    size = function(i) return native.image_size(i) end,
    pixel = function(i, x, y) return native.image_pixel(i, x, y) end,
    pixels = function(i)
        local width, height = native.image_size(i)
        local x, y = 0, 1
        return function()
            x = x + 1
            if x > width then x, y = 1, y + 1 end
            if y <= height then return x, y, native.image_pixel(i, x, y) end
        end
    end,
}

tilemap = { tiles = {} }
tiles_type = {}
function tilemap.tiles.new() return object({ cells = {} }, tiles_type) end
function tilemap.tiles.clear(t) t.cells = {} return t end
function tilemap.tiles.remove(t, x, y) t.cells[x .. "," .. y] = nil return t end
function tilemap.tiles.set(t, x, y, tile)
    local flags = 0
    if type(tile) == "table" then
        flags = (tile.h_flip and 1 or 0) + (tile.v_flip and 2 or 0) + (tile.rotate_90 and 4 or 0)
        tile = tile.index
    end
    t.cells[x .. "," .. y] = { x, y, tile, flags }
    return t
end
function tilemap.tiles.get_tile(t, x, y)
    local c = t.cells[x .. "," .. y]
    return c and c[3]
end
function tilemap.tiles.get_info(t, x, y)
    local c = t.cells[x .. "," .. y]
    return c and { index = c[3], h_flip = c[4] % 2 == 1, v_flip = math.floor(c[4] / 2) % 2 == 1, rotate_90 = c[4] >= 4 } or nil
end
function tilemap.tiles.iterator(t)
    local key, c
    return function()
        key, c = next(t.cells, key)
        if c then return c[1], c[2], c[3] end
    end
end

local function pretty(v, indent, seen)
    if type(v) ~= "table" then return type(v) == "string" and quote(v) or tostring(v) end
    if seen[v] then return "<table inside itself>" end
    if next(v) == nil then return "{}" end
    seen[v] = true
    local keys, lines = {}, {}
    for k in pairs(v) do keys[#keys + 1] = k end
    table.sort(keys, function(a, b)
        if type(a) == type(b) and type(a) ~= "table" and type(a) ~= "boolean" then return a < b end
        return tostring(a) < tostring(b)
    end)
    for _, k in ipairs(keys) do lines[#lines + 1] = indent .. "  " .. tostring(k) .. " = " .. pretty(v[k], indent .. "  ", seen) end
    seen[v] = nil
    return "{\n" .. table.concat(lines, ",\n") .. "\n" .. indent .. "}"
end
function pprint(...)
    for i = 1, select("#", ...) do print(pretty((select(i, ...)), "", {})) end
end

---- Loading and running the scripts -----------------------------------------------

-- Modules come from the project and its libraries.
local loaded = {}
local searchers = package.searchers or package.loaders
if searchers then for i = #searchers, 2, -1 do searchers[i] = nil end end
local lua_require = require
function require(name)
    if package.loaded[name] ~= nil then return package.loaded[name] end
    if loaded[name] == nil then
        local path = "/" .. name:gsub("%.", "/") .. ".lua"
        local source = host("source", path)
        if not source then return lua_require(name) end
        local fn, problem = load(source, "@" .. path)
        if not fn then error(problem, 0) end
        local result = fn(name)
        loaded[name] = result == nil and true or result
    end
    return loaded[name]
end

local scripts, commands = {}, {}
local function trace(e)
    return is_message(e) and tostring(e) or type(e) == "string" and e or tostring(e)
end
local function warn(e) io.stderr:write("ERROR:EDITOR: ", trace(e), "\n") end
--- A mistake in one script does not stop the others.
local function call(script, name, ...)
    local fn = type(script.module) == "table" and script.module[name]
    if not fn then return nil end
    local ok, out = pcall(fn, ...)
    if ok then return out end
    warn(script.path .. ": " .. name .. ": " .. trace(out))
end

function M.load(paths)
    if info.prelude then
        local fn, problem = load(info.prelude, "@defold prelude.lua")
        if fn then
            schemas["bundle.output-directory"] = { kind = "string" }
            schemas["bundle.open-output-directory"] = { kind = "boolean", default = true }
            schemas["build.texture-compression"] = { kind = "boolean" }
            local ok, e = pcall(fn)
            if not ok then warn(e) end
        else warn(problem) end
    end
    for _, path in ipairs(paths) do
        local fn, problem = load(host("source", path) or "", "@" .. path)
        if not fn then warn(problem)
        else
            local ok, module = pcall(fn)
            if ok then
                scripts[#scripts + 1] = { path = path, module = module }
                for k, s in pairs(call(scripts[#scripts], "get_prefs_schema") or {}) do schemas[k] = s end
            else warn(module) end
        end
    end
end

local function query_result(q, selections)
    local out = {}
    if q.argument then out.argument = nil end
    if q.active_view then
        if not selections.view or selections.view.type ~= q.active_view.type then return nil end
        out.active_view = received(selections.view.node)
    end
    if q.selection then
        local list = {}
        for i, n in ipairs(selections[q.selection.type] or {}) do list[i] = type(n) == "string" and n or received(n) end
        if #list == 0 then return nil end
        out.selection = q.selection.cardinality == "many" and list or list[1]
        if q.selection.cardinality ~= "many" and #list > 1 then out.selection = list[1] end
    end
    return out
end
--- What can be run with the current selection.
function M.commands(selections)
    commands = {}
    local out = {}
    for _, script in ipairs(scripts) do
        for _, c in ipairs(call(script, "get_commands") or {}) do
            local context = query_result(c.query or {}, selections)
            local active = context and c.run
            if active and c.active then
                local ok, yes = pcall(c.active, context)
                if not ok then warn(script.path .. ": " .. tostring(text_of(c.label)) .. ": " .. trace(yes)) end
                active = ok and yes
            end
            if active then
                commands[#commands + 1] = { run = c.run, context = context }
                out[#out + 1] = { label = tostring(c.label), path = script.path, locations = c.locations, id = c.id }
            end
        end
    end
    return out
end
--- Older scripts give back a list of what to do.
local function act(actions)
    if type(actions) ~= "table" then return end
    for _, a in ipairs(actions) do
        if type(a) == "table" and a.action == "set" then editor.transact({ editor.tx.set(a.node_id, a.property, a.value) })
        elseif type(a) == "table" and a.action == "shell" then editor.execute((table.unpack or unpack)(a.command)) end
    end
end
function M.run(index) act(commands[index].run(commands[index].context)) end
--- Hooks are only taken from /hooks.editor_script. A mistake in one is passed on: it stops a build.
function M.hook(name, options)
    for _, script in ipairs(scripts) do
        local fn = script.path == "/hooks.editor_script" and type(script.module) == "table" and script.module[name]
        if fn then act(fn(options)) end
    end
end

return function(request)
    local r = json.decode(request)
    local ok, out = pcall(M[r.call], (table.unpack or unpack)(r.args, 1, 4))
    return json.encode(ok and { __object = true, value = sent(out) } or { error = trace(out) })
end
