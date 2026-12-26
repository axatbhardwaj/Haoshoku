[meta]
name = "Omarchy"
description = "Active Omarchy palette"
variant = "{{ mode }}"
inherits = "vicinae-{{ mode }}"
[colors.core]
background = "{{ background }}"
foreground = "{{ foreground }}"
accent = "{{ accent }}"
accent_foreground = "{{ selection_foreground }}"
secondary_background = "{{ dark_background }}"
border = "{{ mix background accent 38 }}"
[colors.text]
muted = "{{ muted }}"
selection = {background = "{{ selection }}", foreground = "{{ selection_foreground }}"}
[colors.list.item.selection]
background = "{{ mix background accent 24 }}"
foreground = "{{ foreground }}"
secondary_foreground = "{{ accent }}"
[colors.input]
border_focus = "{{ accent }}"
