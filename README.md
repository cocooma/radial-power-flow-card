# Radial Power Flow Card

[![hacs_badge](https://img.shields.io/badge/HACS-Custom-41BDF5.svg)](https://github.com/hacs/integration)
[![Validate](https://github.com/cocooma/radial-power-flow-card/actions/workflows/validate.yml/badge.svg)](https://github.com/cocooma/radial-power-flow-card/actions/workflows/validate.yml)
[![Release](https://img.shields.io/github/v/release/cocooma/radial-power-flow-card)](https://github.com/cocooma/radial-power-flow-card/releases)

Home Assistant cards that put the house in the middle and every device around it. Bubble size follows each device's current power (`radial-power-flow-card`) or its energy use today (`radial-energy-flow-card`), and the layout reshuffles smoothly when something big switches on.

No build step, a single JS file with both cards.

![Radial Power Flow Card](docs/screenshot.png)

## Install

### HACS

[![Open your Home Assistant instance and open this repository in HACS.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=cocooma&repository=radial-power-flow-card&category=plugin)

Or by hand: HACS → ⋮ → Custom repositories → `https://github.com/cocooma/radial-power-flow-card`, type **Dashboard**. Then download it and reload the browser.

### Manual

Copy `radial-power-flow-card.js` to `config/www/`, then add a dashboard resource:
`/local/radial-power-flow-card.js` (type: JavaScript module).

## Config

```yaml
type: custom:radial-power-flow-card
title: House Consumption
grid: sensor.grid_power              # + import, - export
battery:
  entity: sensor.battery_power       # + discharge, - charge
  state_of_charge: sensor.battery_soc
# solar: sensor.solar_power
# home: sensor.house_power           # optional, otherwise grid + battery + solar
max_power: 3000                      # W where a bubble reaches max size
show_other: true                     # bubble for untracked consumption
devices:
  - entity: sensor.kitchen_tv_power
    name: Kitchen TV
  - entity: sensor.garage_fridges_power
    name: Garage Fridges
    color: "#4dd0e1"
  - sensor.oven_power                # short form, uses friendly_name
```

### Devices behind other devices

If one meter sits upstream of others (a smart plug feeding a power strip, a sub-board), list the downstream ones as `children`. They hang off their parent with their own line, and only the parent counts toward `Other`, so nothing is counted twice:

```yaml
devices:
  - entity: sensor.homeserver_network_power
    name: HomeServer/Network
    children:
      - entity: sensor.starlink_power
        name: Starlink
```

Children can have children of their own, and this works the same on the energy card.

Any sensor can take `invert: true` if its sign is the other way round. kW sensors are converted automatically.

| Option | Default | |
|---|---|---|
| `min_radius` / `max_radius` | 28 / 60 | bubble radius range |
| `max_power` | 3000 | power (W) that gives `max_radius` |
| `scale` | `sqrt` | `sqrt` (area follows power), `linear`, `log`, `fixed` |
| `hide_zero` | false | hide devices below `zero_threshold` |
| `zero_threshold` | 1 | W |
| `show_other` / `other_name` | false / Other | untracked consumption bubble |
| `device_line_color` | `home` | `home` or `device` |
| `spoke_length` | 45 | preferred gap between home and devices |
| `show_house_sources` | true | split the house bubble into solar / grid / battery (needs solar or battery) |
| `zoom` | true | pinch / Ctrl+scroll to zoom, drag to pan, double-click to reset |
| `max_zoom` | 4 | |

Clicking a bubble opens more-info for its entity.

With solar or a battery configured, the house bubble shows where its power comes from: a line each for solar (orange), grid (blue) and battery (green), and a ring around it with each source's share. Hover it for the numbers. With a battery too, a last line shows what is charging it (solar and grid dots with their share).

## Energy card

Same look, but kWh for a period instead of live watts. Values come from Home Assistant's long-term statistics (the same data as the energy dashboard), so point it at your normal cumulative energy sensors; no utility meters needed. Refreshes every minute.

```yaml
type: custom:radial-energy-flow-card
title: Daily Consumption
period: today                        # yesterday, this_week, last_week, this_month, last_month, this_year
grid:
  import: sensor.grid_import_energy
  export: sensor.grid_export_energy
battery:
  charge: sensor.battery_charge_energy
  discharge: sensor.battery_discharge_energy
  charge_from_grid: sensor.grid_to_battery_energy   # optional, see below
solar: sensor.solar_energy
# home: sensor.house_energy          # optional, otherwise worked out from the above
max_energy: 10                       # kWh where a bubble reaches max size
show_other: true
devices:
  - entity: sensor.dishwasher_energy
    name: Dishwasher
  - entity: sensor.towel_rail_energy_today
    use_state: true                  # sensor already resets daily, read it as-is
```

The battery shows how much it charged (↓) and discharged (↑), and how the charge splits between solar (orange dot) and grid (blue dot). Hover it for the full numbers. Daily totals alone can't tell when the battery charged, so without `charge_from_grid` the card assumes solar filled it first, the same as the energy dashboard does. If your inverter reports grid-to-battery energy (or you integrate a grid-to-battery power sensor), set `charge_from_grid` to get the real split. The power card takes the same option with a power sensor.

The sensors need statistics (`state_class: total` or `total_increasing`), which is true for anything you can pick in the energy dashboard. Layout, scaling, zoom and the other options work the same as on the power card, with `max_energy` in place of `max_power` and `zero_threshold` in kWh (default 0.01).

## Zoom

- Phone/tablet: pinch to zoom, drag with one finger to pan once zoomed in.
- Desktop: pinch on the trackpad or Ctrl/⌘ + scroll; drag to pan; double-click to zoom in or reset.
- The +, − and ⟲ buttons in the top-right corner do the same.

Plain scrolling still scrolls the dashboard, and the zoom stays put while values update.
