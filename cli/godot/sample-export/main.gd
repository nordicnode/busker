extends Control
## Shows parsed export presets + validation problems. No export run.
## PROTOTYPE — NOT SHIPPED.

const ExportPresets := preload("res://export_presets.gd")

@onready var label: Label = $Label


func _ready() -> void:
	var result := ExportPresets.load_presets()
	var lines: Array[String] = ["Export presets (structure only, no export run):"]
	for preset in result["presets"]:
		lines.append("%s [%s] -> %s" % [preset["name"], preset["platform"],
			preset["export_path"]])
	if result["problems"].is_empty():
		lines.append("Validation: OK (templates not included/downloaded)")
	else:
		for problem in result["problems"]:
			lines.append("Problem: " + problem)
	label.text = "\n".join(lines)
