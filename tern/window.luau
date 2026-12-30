if tern.runtime.os ~= "linux" then
	return
end

-- Tern 1.0.7 returns daemon IDs unchanged below this bit. Above it, IDs are
-- packed Lua handles, including every remote pane, not local daemon identities.
local PACKED_PANE_ID = 2 ^ 52
local MAX_SELECTION_CHARS = 64000

local function handle_request(line, cx)
	local request = tern.json.decode(line)
	local response = { id = request.id, pane = "" }
	local pane = cx.session:focused()
	local is_local_pane = pane ~= nil and pane < PACKED_PANE_ID
	if is_local_pane then
		response.pane = string.format("%.0f", pane)
	end

	if request.method == "Selection" then
		response.text = ""
		response.truncated = false
		if is_local_pane then
			-- Omitting pane would let Tern read a selection from another pane.
			local ok, selection = pcall(cx.session.selection, cx.session, pane, { max_chars = MAX_SELECTION_CHARS })
			if ok and selection and selection.pane == pane
				and (selection.kind == "terminal" or selection.kind == "agent")
				and not selection.text:find("\0", 1, true)
			then
				response.text = selection.text
				response.truncated = selection.chars_clipped == true
			end
		end
	end

	return response
end

local helper

local function send(message)
	if helper then
		-- The helper can exit before Tern delivers its exit callback.
		pcall(helper.write, helper, tern.json.encode(message) .. "\n")
	end
end

-- Tern closes the child's stdin when the window VM is dropped, also on reload.
helper = tern.process.spawn({ "gjs", "-m", tern.plugin.dir .. "/helper.js" }, {
	stdout = function(line, cx)
		send(handle_request(line, cx))
	end,
	exit = function()
		helper = nil
	end,
})

tern.on("focus", function()
	send({ changed = true })
end)
