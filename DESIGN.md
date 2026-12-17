---
version: alpha
name: Lunar Ledger
description: "An almanac-at-night iOS style: a pure black stage, one lit matte sphere as the hero object, a heavy white grotesk headline stack, and below it a ruled monospace ledger — caps labels, dotted leaders, right-aligned values — opened by a single white pill row. Charts are hairline axes with right-aligned mono ticks and exactly one white slider thumb. No colour anywhere; light itself is the accent."
colors:
  primary: "#FFFFFF"
  thumb: "#FFFFFF"
  light:
    stage: "#F2F2F0"
    raised: "#E6E6E3"
    track: "#D9D9D6"
    leader: "#BDBDBA"
    ink: "#0B0B0B"
    text: "#262626"
    secondary: "#6B6B6B"
    tertiary: "#9A9A9A"
    sphere-lit: "#3A3D40"
    sphere-dark: "#D0D0CD"
  dark:
    stage: "#000000"
    stage-lift: "#121212"
    raised: "#1C1C1C"
    track: "#2A2A2A"
    leader: "#3A3A3A"
    ink: "#FFFFFF"
    text: "#E4E4E4"
    secondary: "#8C8C8C"
    tertiary: "#555555"
    sphere-lit: "#C9CDD0"
    sphere-dark: "#141414"
typography:
  headline-stack: { fontFamily: SF Pro, fontSize: 40px, fontWeight: 800, lineHeight: 1.08, letterSpacing: -1.0px }
  page-title: { fontFamily: SF Pro, fontSize: 32px, fontWeight: 800, lineHeight: 1.1, letterSpacing: -0.8px }
  hero-figure: { fontFamily: SF Mono, fontSize: 64px, fontWeight: 500, lineHeight: 1.0, letterSpacing: -2px }
  pill-label: { fontFamily: SF Mono, fontSize: 16px, fontWeight: 500, lineHeight: 1.2, letterSpacing: 1.2px }
  ledger-row: { fontFamily: SF Mono, fontSize: 15.5px, fontWeight: 400, lineHeight: 1.2, letterSpacing: 1.4px }
  ledger-value: { fontFamily: SF Mono, fontSize: 15.5px, fontWeight: 500, lineHeight: 1.2, letterSpacing: 1.0px }
  section-caps: { fontFamily: SF Mono, fontSize: 11.5px, fontWeight: 500, lineHeight: 1.2, letterSpacing: 2.4px }
  axis-tick: { fontFamily: SF Mono, fontSize: 12px, fontWeight: 400, lineHeight: 1.2, letterSpacing: 0.6px }
  caption: { fontFamily: SF Mono, fontSize: 11px, fontWeight: 400, lineHeight: 1.3, letterSpacing: 1.0px }
  body: { fontFamily: SF Pro, fontSize: 16px, fontWeight: 400, lineHeight: 1.45 }
rounded:
  none: 0px
  bar: 1px
  track: 6px
  pill: 9999px
  sphere: 9999px
spacing:
  page-margin: 28px
  ledger-inset: 38px
  ledger-row: 38px
  pill-height: 36px
  leader-gap: 8px
  section-gap: 32px
  chart-height: 160px
---

# Design System: Lunar Ledger (iOS)

All dimensions are iOS points (1px in front matter = 1pt). Reference device: 402pt-wide iPhone. Everything here describes the *style* — example labels belong to a sleep almanac but the grammar carries to any data-at-night product.

## 1. Visual Theme & Atmosphere

Lunar Ledger is an observatory log printed on black. The stage is pure `#000000`, edge to edge, with at most a barely-perceptible lift to `#121212` in the lower half — like a sky that is darker overhead. Nothing sits in a card. Content is three things only: **a heavy white headline**, **one lit object**, and **a ledger**.

The **lit object** is a matte sphere: a perfect circle whose body is near-black (`#141414`) with a soft radial falloff and a crisp crescent of pale silver light (`#C9CDD0`) on one limb. It is the only illustrative thing on a screen, sized huge on the cover (≈ 75% of width) and tiny (14–18pt) as a row glyph. Its lit fraction always *means* something — a phase, a percentage, a ratio.

The **ledger** is the signature move: a column of monospace ALL-CAPS labels, each followed by a 1pt dotted/hairline leader that runs to a right-aligned mono value — like a ship's log or a printed timetable. The ledger is opened by a **white pill row**: the same row, but inverted — white capsule, black mono text — marking the headline metric. Exactly one pill per screen.

Charts are **hairline axes**: mono ticks right-aligned on the trailing edge (0 / 25 / 50 / 75 / 100), mono time labels across the top, one thick white bar for the data, and a single white circular **slider thumb** on a dark rounded track with dotted ticks. White is the only "accent" — the light source.

**Key Characteristics:**
- Pure black stage (`#000000`), no cards, no shadows, no colour
- Heavy (800) white SF Pro headline stack with a small line glyph trailing each line
- One matte half-lit sphere as hero object; mini spheres as row glyphs
- Monospace caps ledger with dotted leaders and right-aligned values
- One white pill row per screen = the headline metric, inverted
- Hairline charts, mono ticks on the right, exactly one white thumb
- Two type voices: heavy grotesk for headlines, mono caps for every datum

## 2. Color Palette & Roles

### Accent
- **Light White** (`#FFFFFF`): the pill fill, the slider thumb, the data bar, headline text. It is the light in the sky — used for the one thing that matters on each layer.

### Canvas & Surfaces (Dark — primary mode)
- **Stage** (`#000000`): the only background.
- **Stage Lift** (`#121212`): optional bottom vignette, never a hard edge.
- **Raised** (`#1C1C1C`): slider track, segmented-toggle track.
- **Track** (`#2A2A2A`): inactive toggle segment, chart baseline zone.
- **Leader** (`#3A3A3A`): dotted leaders, hairline rules, chart grid.

### Text
- **Ink** (`#FFFFFF`): headlines, values in emphasis, pill background.
- **Text** (`#E4E4E4`): ledger labels and values.
- **Secondary** (`#8C8C8C`): axis ticks, captions, section caps.
- **Tertiary** (`#555555`): inactive toggle label, disabled ticks, footnotes.

### Sphere
- **Sphere Lit** (`#C9CDD0`): lit limb, cool silver, never pure white (white is reserved for UI).
- **Sphere Dark** (`#141414`→`#050505` radial): the unlit body; add a faint grain via 1px noise dots at 6% opacity.

### Light mode
Inverts to a paper almanac (`#F2F2F0` stage, `#0B0B0B` ink, black pill with white text). Shipping default is dark.

### Semantic
No red/green. "Good" vs "poor" is shown by the length of a white bar and the lit fraction of a sphere, never by hue.

## 3. Typography Rules

### Font Family
- **Headlines**: SF Pro, weight 800 (`.heavy`), tight tracking.
- **Every datum**: SF Mono (`.system(design: .monospaced)`), ALL CAPS, letter-spaced 1.0–2.4pt.
- **Prose** (rare): SF Pro 16pt regular, Secondary.

### Hierarchy

| Role | Font | Size | Weight | Colour | Tracking | Notes |
|------|------|------|--------|--------|----------|-------|
| Headline Stack | SF Pro | 40pt | 800 | Ink | −1.0 | 2–3 lines, each with a 22pt line glyph trailing |
| Page Title | SF Pro | 32pt | 800 | Ink | −0.8 | Feed / stats / detail headers |
| Hero Figure | SF Mono | 64pt | 500 | Ink | −2 | One per screen at most |
| Pill Label | SF Mono | 16pt | 500 | Black on white | +1.2 | Inside the pill row |
| Ledger Row | SF Mono | 15.5pt | 400 | Text | +1.4 | Caps label |
| Ledger Value | SF Mono | 15.5pt | 500 | Text | +1.0 | Right-aligned |
| Section Caps | SF Mono | 11.5pt | 500 | Secondary | +2.4 | Above hairline dividers |
| Axis Tick | SF Mono | 12pt | 400 | Secondary | +0.6 | Right-aligned on trailing edge |
| Caption | SF Mono | 11pt | 400 | Tertiary | +1.0 | Legends, footnotes |

### Principles
- Grotesk speaks, mono measures. Never set a number in SF Pro; never set a headline in mono.
- Mono is always ALL CAPS with positive tracking; headlines are always sentence/title case, negative tracking.
- Time is written in almanac shorthand: `11:20P`, `6:45A`, `1H 42M`, `9/17`.

## 4. Component Stylings

### Pill Row (headline metric)
- 36pt tall capsule, white fill, full ledger width (page margin 28pt from each edge)
- Label left (14pt inset), value right (14pt inset), both SF Mono 16pt 500 black
- One per screen, always the first row of a ledger

### Ledger Row
- 38pt tall, inset 14pt inside the pill's width so labels align with the pill's text
- Caps label → 8pt gap → 1pt leader (round dots 1-on-4 in `#4A4A4A`, or a solid hairline in `#3A3A3A`; dots need the brighter value to survive on pure black) → 8pt gap → value
- No row backgrounds, no chevrons; tappable rows simply highlight leader to `#8C8C8C`

### Matte Sphere
- Circle; body radial gradient `#1A1A1A` center-right → `#050505` edge
- Lit limb: a silver (`#C9CDD0`→`#9EA3A7`) circle behind, offset by the phase, masked to the sphere
- Grain: Canvas noise dots, 0.06 opacity. No glow, no outer shadow
- Sizes: 300pt hero; 120pt detail; 16pt row glyph

### Hairline Chart
- Top row: mono time labels (NOW, 6A, 12P…)
- Trailing column: ticks 100/75/50/25/0, right-aligned
- Grid: none, or 0.5pt `#1C1C1C`; baseline 1pt `#3A3A3A`
- Data: white bars (1pt radius) — one thick bar for the hero value, thin `#3A3A3A` bars for the rest
- Thumb: 28pt white circle on a 12pt `#1C1C1C` capsule track with 2pt dots every step, brighter dots at majors

### Segmented Toggle (DAY / WEEK)
- Mono caps labels left/right; between them a 52×28 `#1C1C1C` capsule with a 24pt white thumb
- Active label Text, inactive Tertiary

### Tab Bar
- Bare mono caps tab labels with a 4pt white dot above the active one, on pure black, hairline on top. No pill, no blur, no tint.

## 5. Layout Principles

### Spacing System
Base 4pt. Page margin 28pt. Ledger text inset 42pt (28 + 14). Row 38pt. Section gap 32pt.

### Vertical Rhythm (cover)
Headline stack at safe-area top + 24 → sphere centred in the middle third → pill + ledger in the lower third → toggle/tab bar.

### Screen Archetypes
- **Cover**: headline stack, hero sphere, pill + 3-row ledger.
- **List (feed)**: title, section caps + hairline, rows of [mini sphere · mono date · leader · score].
- **Chart (stats)**: title, hero figure, hairline chart, thumb slider, mono legend.
- **Sheet (detail)**: small sphere + title, pill, 12 ledger rows, hairline hypnogram.

### Whitespace
Black is the material. Leave the sphere a lot of air — at least 40pt clear on every side.

### Border Radius Scale
0 (rules) · 1pt (bars) · 6pt (track) · full (pill, thumb, sphere).

## 6. Depth & Elevation
None. Flat black; the sphere's shading is the only depth cue and it is *illustration*, not elevation. No shadows, no blur materials, no glass.

## 7. Do's and Don'ts

### Do
- Keep the stage pure black
- Make every number mono, caps, letter-spaced
- Run a leader between every label and value
- Keep exactly one pill and one thumb per screen
- Let the sphere's lit fraction encode real data

### Don't
- Don't introduce colour — not for status, not for links
- Don't put content in cards or rounded panels
- Don't use pure white for the sphere's light (it competes with the pill)
- Don't set headlines in mono or numbers in SF Pro
- Don't use gradients anywhere except inside the sphere
