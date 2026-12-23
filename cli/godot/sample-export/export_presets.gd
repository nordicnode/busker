extends RefCounted
## Parse + validate res://export_presets.cfg structure only.
## Does NOT export and does NOT download export templates; a valid
## preset here is not proof an export would succeed.
## PROTOTYPE — NOT SHIPPED.

const PRESETS_PATH := "res://export_presets.cfg"
const PLATFORM_EXTENSIONS := {
	"Linux": ".x86_64",
	"Windows Desktop": ".exe",
	"Web": ".html",
}


static func load_presets(path: String = PRESETS_PATH) -> Dictionary:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err != OK:
		return {"error": err, "presets": [], "problems": ["cannot load " + path]}
	var presets: Array = []
	var index := 0
	while cfg.has_section("preset.%d" % index):
		var section := "preset.%d" % index
		presets.append({
			"name": cfg.get_value(section, "name", ""),
			"platform": cfg.get_value(section, "platform", ""),
			"runnable": cfg.get_value(section, "runnable", false),
			"export_path": cfg.get_value(section, "export_path", ""),
		})
		index += 1
	return {"error": OK, "presets": presets,
		"problems": validate_presets(presets)}


static func validate_presets(presets: Array) -> Array:
	var problems: Array = []
	if presets.is_empty():
		problems.append("no presets defined")
	var seen_names := {}
	for preset in presets:
		var preset_name: String = preset.get("name", "")
		var platform: String = preset.get("platform", "")
		var export_path: String = preset.get("export_path", "")
		if preset_name.is_empty():
			problems.append("preset with empty name")
		elif seen_names.has(preset_name):
			problems.append("duplicate preset name: " + preset_name)
		seen_names[preset_name] = true
		if not PLATFORM_EXTENSIONS.has(platform):
			problems.append("unknown platform: " + platform)
		elif not export_path.ends_with(PLATFORM_EXTENSIONS[platform]):
			problems.append(preset_name + ": export_path must end "
				+ PLATFORM_EXTENSIONS[platform])
		if not export_path.begins_with("build/"):
			problems.append(preset_name + ": export_path must be under build/")
		if export_path.contains("..") or export_path.begins_with("/"):
			problems.append(preset_name + ": export_path must be relative, no ..")
		if typeof(preset.get("runnable")) != TYPE_BOOL:
			problems.append(preset_name + ": runnable must be bool")
	return problems
