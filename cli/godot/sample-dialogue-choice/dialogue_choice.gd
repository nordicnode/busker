extends RefCounted
## Branching dialogue-choice logic — PROTOTYPE,
## NOT SHIPPED. Pure logic, no rendering, no
## autoload, no RNG: a conversation graph as data
## (nodes, choices, requirements, effects), one
## gatekeeper story, gold/reputation/flags state,
## locked choices with reasons, endings, and
## records. Refused choices change and emit
## nothing. Whole state persists via ConfigFile,
## whole-file validated.

signal choice_made(choice_id: String, next_node: String)
signal node_changed(node_id: String)
signal flag_set(flag: String)
signal reputation_changed(value: int)
signal conversation_finished(ending: String)
signal state_changed

const START_NODE := "start"
const START_GOLD := 30
const MIN_REPUTATION := -100
const MAX_REPUTATION := 100
const KNOWN_FLAGS := ["honest", "lied", "bribed",
	"helped", "grateful", "inside"]
# Choice fields: id, text, next, and optionally
# requires {min_gold, min_reputation, flag,
# not_flag} and effects {gold, reputation,
# set_flag, clear_flag}. Ending nodes have
# "ending" and no choices.
const GRAPH := {
	"start": {"speaker": "Gatekeeper",
		"text": "Halt. State your business.",
		"choices": [
			{"id": "greet", "text": "Good day. I seek entry.",
				"next": "ask_name",
				"effects": {"reputation": 2}},
			{"id": "demand", "text": "Open the gate. Now.",
				"next": "insulted",
				"effects": {"reputation": -10}},
			{"id": "bribe_offer",
				"text": "Perhaps 20 gold helps?",
				"next": "bribed_node",
				"requires": {"min_gold": 20},
				"effects": {"gold": -20,
					"set_flag": "bribed"}},
			{"id": "leave_start", "text": "Never mind.",
				"next": "end_left"}]},
	"ask_name": {"speaker": "Gatekeeper",
		"text": "Name and purpose?",
		"choices": [
			{"id": "truth", "text": "A traveller, honestly.",
				"next": "errand",
				"effects": {"reputation": 5,
					"set_flag": "honest"}},
			{"id": "lie", "text": "I am the inspector.",
				"next": "errand",
				"effects": {"set_flag": "lied"}},
			{"id": "ask_work", "text": "Any work going?",
				"next": "errand",
				"effects": {"reputation": 2}}]},
	"insulted": {"speaker": "Gatekeeper",
		"text": "Watch your tone, traveller.",
		"choices": [
			{"id": "apologise", "text": "Sorry. Long road.",
				"next": "ask_name",
				"effects": {"reputation": 5}},
			{"id": "threaten", "text": "You will regret this.",
				"next": "end_arrested",
				"effects": {"reputation": -20}},
			{"id": "leave_insulted", "text": "I will go.",
				"next": "end_left"}]},
	"bribed_node": {"speaker": "Gatekeeper",
		"text": "A generous traveller. In you go.",
		"choices": [
			{"id": "enter_bribed", "text": "Thank you.",
				"next": "end_welcomed",
				"effects": {"set_flag": "inside"}},
			{"id": "ask_receipt", "text": "Receipt, please?",
				"next": "end_welcomed",
				"effects": {"reputation": -2,
					"set_flag": "inside"}}]},
	"errand": {"speaker": "Gatekeeper",
		"text": "Help shift these crates first?",
		"choices": [
			{"id": "help", "text": "Gladly.",
				"next": "gate_open",
				"effects": {"gold": 15, "reputation": 10,
					"set_flag": "helped"}},
			{"id": "negotiate",
				"text": "Honest work, honest pay: 25.",
				"next": "gate_open",
				"requires": {"flag": "honest"},
				"effects": {"gold": 25, "reputation": 5,
					"set_flag": "helped"}},
			{"id": "refuse_errand", "text": "Not my job.",
				"next": "gate_closed",
				"effects": {"reputation": -5}}]},
	"gate_open": {"speaker": "Gatekeeper",
		"text": "Gate is open. Welcome.",
		"choices": [
			{"id": "enter_open", "text": "Enter.",
				"next": "end_welcomed",
				"effects": {"set_flag": "inside"}},
			{"id": "thank", "text": "Thank you kindly.",
				"next": "end_welcomed",
				"effects": {"reputation": 5,
					"set_flag": "grateful"}}]},
	"gate_closed": {"speaker": "Gatekeeper",
		"text": "Then the gate stays shut.",
		"choices": [
			{"id": "bribe_closed",
				"text": "Perhaps 20 gold helps?",
				"next": "bribed_node",
				"requires": {"min_gold": 20},
				"effects": {"gold": -20,
					"set_flag": "bribed"}},
			{"id": "sneak", "text": "Slip past as inspector.",
				"next": "end_sneaked",
				"requires": {"flag": "lied"},
				"effects": {"reputation": -5,
					"set_flag": "inside"}},
			{"id": "plead", "text": "Please, I mean no harm.",
				"next": "gate_open",
				"requires": {"min_reputation": 5}},
			{"id": "leave_closed", "text": "Fine, goodbye.",
				"next": "end_left"}]},
	"end_welcomed": {"speaker": "Gatekeeper",
		"text": "Mind the market crowds.",
		"ending": "welcomed", "choices": []},
	"end_left": {"speaker": "Gatekeeper",
		"text": "Safe travels, then.",
		"ending": "left", "choices": []},
	"end_arrested": {"speaker": "Gatekeeper",
		"text": "Guards! Take this one away.",
		"ending": "arrested", "choices": []},
	"end_sneaked": {"speaker": "Narrator",
		"text": "You are inside. Nobody saw.",
		"ending": "sneaked", "choices": []},
}

var _node := START_NODE
var _gold := START_GOLD
var _reputation := 0
var _flags: Array = []
var _history: Array = []
var _visited: Array = [START_NODE]
var _finished := false
var _completed := 0
var _endings_seen: Array = []
var _total_choices := 0


func _init() -> void:
	restart()


func reset() -> void:
	_completed = 0
	_endings_seen = []
	_total_choices = 0
	restart()


func restart() -> void:
	_node = START_NODE
	_gold = START_GOLD
	_reputation = 0
	_flags = []
	_history = []
	_visited = [START_NODE]
	_finished = false
	state_changed.emit()


func node_id() -> String:
	return _node


func speaker() -> String:
	return String(GRAPH[_node].get("speaker", ""))


func text() -> String:
	return String(GRAPH[_node].get("text", ""))


func gold() -> int:
	return _gold


func reputation() -> int:
	return _reputation


func flags() -> Array:
	return _flags.duplicate()


func has_flag(flag: String) -> bool:
	return _flags.has(flag)


func history() -> Array:
	return _history.duplicate()


func visited() -> Array:
	return _visited.duplicate()


func is_finished() -> bool:
	return _finished


func ending() -> String:
	return String(GRAPH[_node].get("ending", ""))


func completed() -> int:
	return _completed


func endings_seen() -> Array:
	return _endings_seen.duplicate()


func total_choices() -> int:
	return _total_choices


func _lock_reason(choice: Dictionary) -> String:
	var req: Dictionary = choice.get("requires", {})
	if req.has("min_gold") \
			and _gold < int(req["min_gold"]):
		return "needs %d gold" % int(req["min_gold"])
	if req.has("min_reputation") \
			and _reputation < int(req["min_reputation"]):
		return "needs reputation %d" \
			% int(req["min_reputation"])
	if req.has("flag") \
			and not _flags.has(String(req["flag"])):
		return "needs flag %s" % String(req["flag"])
	if req.has("not_flag") \
			and _flags.has(String(req["not_flag"])):
		return "blocked by flag %s" \
			% String(req["not_flag"])
	return ""


func choices() -> Array:
	var out: Array = []
	if _finished:
		return out
	for choice in GRAPH[_node]["choices"]:
		var reason := _lock_reason(choice)
		out.append({"id": String(choice["id"]),
			"text": String(choice["text"]),
			"available": reason == "",
			"lock_reason": reason})
	return out


func available_choices() -> Array:
	var out: Array = []
	for choice in choices():
		if choice["available"]:
			out.append(choice)
	return out


func choose(choice_id: String) -> int:
	if _finished:
		return ERR_UNAVAILABLE
	var picked: Dictionary = {}
	for choice in GRAPH[_node]["choices"]:
		if String(choice["id"]) == choice_id:
			picked = choice
	if picked.is_empty():
		return ERR_INVALID_PARAMETER
	if _lock_reason(picked) != "":
		return ERR_UNAVAILABLE
	var effects: Dictionary = picked.get("effects", {})
	_gold = maxi(0, _gold + int(effects.get("gold", 0)))
	var old_rep := _reputation
	_reputation = clampi(
		_reputation + int(effects.get("reputation", 0)),
		MIN_REPUTATION, MAX_REPUTATION)
	if effects.has("clear_flag"):
		_flags.erase(String(effects["clear_flag"]))
	var new_flag := ""
	if effects.has("set_flag"):
		new_flag = String(effects["set_flag"])
		if not _flags.has(new_flag):
			_flags.append(new_flag)
		else:
			new_flag = ""
	_history.append(choice_id)
	_total_choices += 1
	_node = String(picked["next"])
	_visited.append(_node)
	choice_made.emit(choice_id, _node)
	node_changed.emit(_node)
	if new_flag != "":
		flag_set.emit(new_flag)
	if _reputation != old_rep:
		reputation_changed.emit(_reputation)
	if GRAPH[_node].has("ending"):
		_finished = true
		_completed += 1
		if not _endings_seen.has(ending()):
			_endings_seen.append(ending())
		conversation_finished.emit(ending())
	state_changed.emit()
	return OK


func choose_index(index: int) -> int:
	var available := available_choices()
	if index < 0 or index >= available.size():
		return ERR_INVALID_PARAMETER
	return choose(String(available[index]["id"]))


func validate_graph() -> bool:
	var seen_choices: Array = []
	for node_id_key in GRAPH:
		var node: Dictionary = GRAPH[node_id_key]
		var node_choices: Array = node.get("choices", [])
		if node.has("ending"):
			if not node_choices.is_empty():
				return false
		elif node_choices.is_empty():
			return false
		for choice in node_choices:
			if seen_choices.has(String(choice["id"])):
				return false
			seen_choices.append(String(choice["id"]))
			if not GRAPH.has(String(choice["next"])):
				return false
			for key in choice.get("requires", {}):
				if key not in ["min_gold",
						"min_reputation", "flag",
						"not_flag"]:
					return false
			for key in choice.get("effects", {}):
				if key not in ["gold", "reputation",
						"set_flag", "clear_flag"]:
					return false
	# Every node reachable from start, ignoring locks.
	var reached: Array = [START_NODE]
	var queue: Array = [START_NODE]
	while not queue.is_empty():
		var current: String = queue.pop_front()
		for choice in GRAPH[current]["choices"]:
			var nxt := String(choice["next"])
			if not reached.has(nxt):
				reached.append(nxt)
				queue.append(nxt)
	return reached.size() == GRAPH.size()


func save_dialogue(path: String) -> int:
	var cfg := ConfigFile.new()
	cfg.set_value("dialogue_choice", "node", _node)
	cfg.set_value("dialogue_choice", "gold", _gold)
	cfg.set_value("dialogue_choice", "reputation",
		_reputation)
	cfg.set_value("dialogue_choice", "flags", _flags)
	cfg.set_value("dialogue_choice", "history", _history)
	cfg.set_value("dialogue_choice", "visited", _visited)
	cfg.set_value("dialogue_choice", "finished",
		_finished)
	cfg.set_value("dialogue_choice", "completed",
		_completed)
	cfg.set_value("dialogue_choice", "endings_seen",
		_endings_seen)
	cfg.set_value("dialogue_choice", "total_choices",
		_total_choices)
	return cfg.save(path)


func _string_array(value: Variant) -> bool:
	if typeof(value) != TYPE_ARRAY:
		return false
	for item in value:
		if typeof(item) != TYPE_STRING:
			return false
	return true


func load_dialogue(path: String) -> int:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	var node: Variant = cfg.get_value(
		"dialogue_choice", "node", null)
	var gold_v: Variant = cfg.get_value(
		"dialogue_choice", "gold", null)
	var rep_v: Variant = cfg.get_value(
		"dialogue_choice", "reputation", null)
	var flags_v: Variant = cfg.get_value(
		"dialogue_choice", "flags", null)
	var history_v: Variant = cfg.get_value(
		"dialogue_choice", "history", null)
	var visited_v: Variant = cfg.get_value(
		"dialogue_choice", "visited", null)
	var finished_v: Variant = cfg.get_value(
		"dialogue_choice", "finished", null)
	var completed_v: Variant = cfg.get_value(
		"dialogue_choice", "completed", null)
	var endings_v: Variant = cfg.get_value(
		"dialogue_choice", "endings_seen", null)
	var total_v: Variant = cfg.get_value(
		"dialogue_choice", "total_choices", null)
	if typeof(node) != TYPE_STRING \
			or not GRAPH.has(node) \
			or typeof(gold_v) != TYPE_INT or gold_v < 0 \
			or typeof(rep_v) != TYPE_INT \
			or rep_v < MIN_REPUTATION \
			or rep_v > MAX_REPUTATION \
			or not _string_array(flags_v) \
			or not _string_array(history_v) \
			or not _string_array(visited_v) \
			or typeof(finished_v) != TYPE_BOOL \
			or typeof(completed_v) != TYPE_INT \
			or completed_v < 0 \
			or not _string_array(endings_v) \
			or typeof(total_v) != TYPE_INT \
			or total_v < history_v.size() \
			or visited_v.is_empty() \
			or visited_v[-1] != node \
			or finished_v != GRAPH[node].has("ending"):
		return ERR_INVALID_DATA
	var known_choices: Array = []
	var known_endings: Array = []
	for node_id_key in GRAPH:
		if GRAPH[node_id_key].has("ending"):
			known_endings.append(
				String(GRAPH[node_id_key]["ending"]))
		for choice in GRAPH[node_id_key]["choices"]:
			known_choices.append(String(choice["id"]))
	for flag in flags_v:
		if flag not in KNOWN_FLAGS \
				or flags_v.count(flag) > 1:
			return ERR_INVALID_DATA
	for choice_id in history_v:
		if choice_id not in known_choices:
			return ERR_INVALID_DATA
	for visited_id in visited_v:
		if not GRAPH.has(visited_id):
			return ERR_INVALID_DATA
	for seen in endings_v:
		if seen not in known_endings \
				or endings_v.count(seen) > 1:
			return ERR_INVALID_DATA
	if completed_v < endings_v.size() \
			or (finished_v and (completed_v < 1
				or not endings_v.has(
					String(GRAPH[node]["ending"])))):
		return ERR_INVALID_DATA
	_node = node
	_gold = gold_v
	_reputation = rep_v
	_flags = flags_v.duplicate()
	_history = history_v.duplicate()
	_visited = visited_v.duplicate()
	_finished = finished_v
	_completed = completed_v
	_endings_seen = endings_v.duplicate()
	_total_choices = total_v
	state_changed.emit()
	return OK
