# Changelog

Notable changes to WholeBoard. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
WholeBoard has no releases yet, so changes are grouped by date.

## Unreleased

### Added

- Two more checks on the routed board: each crystal's load capacitors should sit within 3 mm of its pins and the
  crystal within 10 mm of the chip's oscillator pin (`rules.crystal_cap_mm`, `rules.crystal_pin_mm`); and each
  chip's decoupling is given a rough inductance (capacitor ESL, track, via) and warned when it cannot hold the
  rail within 5 % through the chip's simulated current step up to 50 MHz (`rules.pdn_ripple_pct`,
  `rules.pdn_z_mohm`, `rules.pdn_f_mhz`). Both show on the board-checks card.
- The project report of a mains board has a review pack: the process and stack-up, the fuse, the isolation barrier,
  the spacing required (with sources) and measured, and the tests a test house would run, marked not performed.
  It is labelled as a review pack, not a certification.
- Return-path check on the routed board: each controlled net should keep a ground or power plane under it on a
  neighbouring layer. Stretches with no plane longer than 1 mm (`max_void_mm`) and crossings from one plane's net
  to another's are warned.
- Two more checks on the routed board: each buck converter's input loop (VIN pin, input capacitor, GND pin) is
  measured and warned above 20 mm² (`rules.hot_loop_mm2`), and other signals running beside a controlled net
  closer than three of its track widths for more than 5 mm are warned (the 3W rule, against crosstalk).
- Publish a board to GitHub (**⋯ → Publish to GitHub…**): a new repository, private by default, with the KiCad
  project, the files for JLCPCB, renders, enclosure, firmware and a README. Publishing again adds the latest
  build as a new commit. Uses the GitHub CLI's sign-in, or a token in *Settings → GitHub*.
- Design with Claude Code: the MCP server (`python -m wholeboard.mcp`) now has the designer's tools, so Claude Code
  can design a board on your Claude plan while WholeBoard builds it and shows each step live. It starts or opens a
  board, records your answers, and gets messages typed in WholeBoard's chat with its next step.
- *Live view* (in the board's header, or press L): the schematic, the board and the 3D render side by side above
  the steps, each replaced as soon as a newer one is made, with TraceMaker's live router in the board view while it
  routes.
- A *Design with Claude Code* screen (from the home page, Workbench setup and Settings → AI) with the steps to
  set it up: the line that adds WholeBoard to Claude Code for this computer, a button that runs it, and whether
  Claude Code is installed and has WholeBoard yet.
- Documentation site (MkDocs Material) with tutorials, how-to guides, generated reference pages, explanation,
  standards and sources, and decision records. Published to GitHub Pages.
- Clear the boards list without deleting any boards, and show the cleared boards again.
- Zoom the whole interface from the top bar (50–200 %, also Ctrl+Alt with + / − / 0).
- Drag handles to resize the board description and chat message boxes.
- Search for local models in Settings: finds Ollama, LM Studio, llama.cpp, Strata, vLLM, Jan and other
  OpenAI-compatible servers on the computer running WholeBoard, shows each chat model with its size, context
  and tool-calling support, and fills in the settings for the one picked.
- Search the LAN for model servers: checks every address in the subnet the computer is on (a subnet larger than a
  /22 is narrowed to the /24 around it), only within the private ranges.
- The model search supports Strata 0.2.9 with DeepSeekV4.1-Flash-1017: it also checks Strata's other ports (8095,
  8090), shows the model as taking tools (Strata's own check reads DeepSeek's tool-call format as none) and says
  when a model reads images. DeepSeek's thinking stays in the history so each tool step keeps its reasoning, and
  a local server gets two hours per reply.
- Long conversations with an OpenAI-compatible model stay inside its context window: near 70 % of it, the older
  steps lose their thinking, long tool results and old specs (falling back to a list of the steps taken), and the
  current spec is given again. The window comes from the server (llama.cpp, Strata, vLLM, LM Studio) or *Settings
  → AI → Context window*; a server that says the prompt is too long gets a shortened one.
- A Summary step for a finished board: the render, price, order button, a tile per check, and the designer's
  things to check before ordering as a checklist. Finished boards open on it.
- Board titles: the designer names each board, and you can rename it. The boards list shows a render, how long
  ago it changed and the price, with a search box once there are six or more.
- A Parts table on the Parts step (JLCPCB number, library type, stock) and the request and answers on the
  Requirements step.
- Keyboard shortcuts (press `?`), a draggable divider between the chat and the steps, and *Hide chat*.
- The tab title and icon show when a board needs an answer, finishes or fails, with optional desktop notifications.
- A narrow-window layout with the boards list in a drawer.
- A test that every colour theme keeps text at WCAG AA contrast.
- Roadmap: antenna keep-outs taken from each vendor's guidance, with separate plastic and metal clearances, then
  checked with a VNA in the real enclosure.

- Rail voltages at the load pins after routing: each tracked power rail is solved as a resistor network through
  its routed tracks and vias, from its regulator or connector to each chip's supply pins at the simulated peak
  current. A pin more than 2 % below the rail is warned (`rules.rail_drop_pct`).

### Changed

- When the AI server can't be reached, the message says why: nothing is listening at that address, or something in
  between (such as a proxy or port forwarder) dropped the connection before the model replied.
- Fewer controls in the board header: the outline, design JSON, folder and delete moved to a **⋯** menu, the tool
  status folds into one *Workbench ready* chip, and the colour theme moved to *Settings → Appearance*.
- Steps that finish with warnings show amber. Answered questions fold down, and the designer's final notes fold
  into the chat with a link to the summary.
- Messages and confirmations appear inside the page, not as browser pop-ups.
- Mounting holes, test points, fiducials, net ties and solder jumpers are no longer listed as parts to buy.
- Darker muted and warning text in the light themes, and dark text on the accent colour in the dark ones, for
  contrast.
- Focus outlines for keyboard users, a skip link, labelled controls and less motion when the system asks for it.

## 2026-10-22

### Added

- Interface profiles (`usb2_hs`, `usb2_fs`, `ethernet_100`, `rmii`, `qspi_flash`, `rf_50`) with length, skew,
  bus matching, via and stub limits, carried by the USB, Ethernet and RP2040 blocks.
- Mains safety: a `mains` section, fuse and isolation-barrier checks, IPC-2221 functional and IEC 62368-1
  reinforced spacing in the net classes and rules file, isolation slots under barrier parts, and a creepage check
  after DRC.
- Panels drawn with KiKit (V-cut or mouse-bite tabs, rails, tooling holes, fiducials), with panel Gerbers, BOM
  and CPL; fiducials on single boards.
- Mouser and DigiKey prices for parts JLCPCB cannot fit; Aisler boards, stencil and assembly; a PCBWay assembly
  link.
- An MCP server (`python -m wholeboard.mcp`) with simulate, power budget, impedance, board checks, quote, stock
  check and bring-up guide tools.
- The benchmark (`python -m wholeboard.bench`) with fifteen reference prompts.
- KiCad hand edits kept across rebuilds; a JLCPCB design-rules file; parts on both sides; fourteen more building
  blocks; IPC-2152 trace heating; heat inside the enclosure.

### Changed

- TraceMaker now routes to the `.kicad_dru` rules, not only the final DRC.
- Nets that look like mains, together with mains-type parts, stop the build until `mains` is declared.

## 2026-10-21

### Added

- The Sim Lab: the simulation on the 3D board, with current flow, LED glow, a heat map, risks and sliders, a tour
  and video recording.
- A guided tour of the interface.
- Building blocks, an expert model, power and impedance checks, bring-up guide, case fitting, other fabs and the
  project report.
